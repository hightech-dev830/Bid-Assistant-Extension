"""Deterministic document generation (no AI): resume/cover letter DOCX with python-docx in the chosen
template (see templates.py), PDF through Microsoft Word (falls back to LibreOffice when Word is unavailable)."""
import json
import re
import shutil
import subprocess
import threading
from datetime import date
from pathlib import Path

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_TAB_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor

from .resume_utils import COMPANY_KEYS, EDUCATION_KEYS, EXPERIENCE_KEYS, pick
from .templates import get as get_template

_word_lock = threading.Lock()
KNOWN_KEYS = set(EXPERIENCE_KEYS) | {
    "name", "full_name", "contact", "contact_info", "email", "phone", "location", "linkedin", "github", "website",
    "headline", "title", "summary", "professional_summary", "profile", "objective",
    "skills", "core_skills", "technical_skills", "core_competencies",
    "education", "certifications", "certificates", "projects",
    "educations", "education_history", "educational_background", "academic_background", "academics", "academic_history",
    "degrees", "certification", "licenses_and_certifications", "licenses", "cover_letter",
}


def safe_name(text: str, limit: int = 60) -> str:
    text = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", text or "").strip().strip(".")
    return re.sub(r"\s+", "_", text)[:limit] or "untitled"


def _as_list(value) -> list:
    if value is None:
        return []
    if isinstance(value, list):
        return value
    if isinstance(value, str):
        return [line.lstrip("-•* ").strip() for line in value.splitlines() if line.strip()]
    return [value]


# ---- low-level OOXML helpers --------------------------------------------------------
# Child order inside w:pPr / w:tcPr / w:tblPr is fixed by the schema; Word rejects files that break it.
_PPR = ("w:pStyle", "w:keepNext", "w:keepLines", "w:pageBreakBefore", "w:framePr", "w:widowControl", "w:numPr",
        "w:suppressLineNumbers", "w:pBdr", "w:shd", "w:tabs", "w:suppressAutoHyphens", "w:kinsoku", "w:wordWrap",
        "w:overflowPunct", "w:topLinePunct", "w:autoSpaceDE", "w:autoSpaceDN", "w:bidi", "w:adjustRightInd",
        "w:snapToGrid", "w:spacing", "w:ind", "w:contextualSpacing", "w:mirrorIndents", "w:suppressOverlap", "w:jc",
        "w:textDirection", "w:textAlignment", "w:textboxTightWrap", "w:outlineLvl", "w:divId", "w:cnfStyle", "w:rPr",
        "w:sectPr", "w:pPrChange")
_TCPR = ("w:cnfStyle", "w:tcW", "w:gridSpan", "w:hMerge", "w:vMerge", "w:tcBorders", "w:shd", "w:noWrap", "w:tcMar",
         "w:textDirection", "w:tcFitText", "w:vAlign", "w:hideMark")
_TBLPR = ("w:tblStyle", "w:tblpPr", "w:tblOverlap", "w:bidiVisual", "w:tblStyleRowBandSize", "w:tblStyleColBandSize",
          "w:tblW", "w:jc", "w:tblCellSpacing", "w:tblInd", "w:tblBorders", "w:shd", "w:tblLayout", "w:tblCellMar", "w:tblLook")


def _put(parent, child, order):
    """Replace or insert `child` in `parent`, keeping the schema order."""
    old = parent.find(child.tag)
    if old is not None:
        parent.remove(old)
    parent.insert_element_before(child, *order[order.index(_short(child.tag)) + 1:])


def _short(tag: str) -> str:
    return "w:" + tag.split("}")[1]


def _el(tag: str, **attrs):
    el = OxmlElement(tag)
    for k, v in attrs.items():
        el.set(qn(f"w:{k}"), str(v))
    return el


def _shd(fill: str):
    return _el("w:shd", val="clear", color="auto", fill=fill)


def _p_border(p, color: str, sides=("bottom",), size=6, space=1):
    bdr = _el("w:pBdr")
    for side in sides:
        bdr.append(_el(f"w:{side}", val="single", sz=size, space=space if side != "left" else 6, color=color))
    _put(p._p.get_or_add_pPr(), bdr, _PPR)


def _p_shade(p, fill: str):
    _put(p._p.get_or_add_pPr(), _shd(fill), _PPR)


def _tint(color: str, amount: float) -> str:
    """Mix a hex colour with white; amount 0 = colour, 1 = white."""
    rgb = [int(color[i:i + 2], 16) for i in (0, 2, 4)]
    return "".join(f"{round(c + (255 - c) * amount):02X}" for c in rgb)


def _table(doc, widths, pads, fills=None):
    """Borderless one-row table. widths in EMU, pads: (left, right, top, bottom) in twips per cell."""
    table = doc.add_table(rows=1, cols=len(widths))
    table.autofit = False
    tbl_pr = table._tbl.tblPr
    borders = _el("w:tblBorders")
    for side in ("top", "left", "bottom", "right", "insideH", "insideV"):
        borders.append(_el(f"w:{side}", val="nil"))
    _put(tbl_pr, borders, _TBLPR)
    _put(tbl_pr, _el("w:tblInd", w=0, type="dxa"), _TBLPR)
    for i, (cell, width) in enumerate(zip(table.rows[0].cells, widths)):
        table.columns[i].width = cell.width = width
        tc_pr = cell._tc.get_or_add_tcPr()
        if fills and fills[i]:
            _put(tc_pr, _shd(fills[i]), _TCPR)
        mar = _el("w:tcMar")
        for side, value in zip(("top", "left", "bottom", "right"), (pads[i][2], pads[i][0], pads[i][3], pads[i][1])):
            mar.append(_el(f"w:{side}", w=value, type="dxa"))
        _put(tc_pr, mar, _TCPR)
    return table.rows[0].cells


TWIP = 635  # EMU per twip


# ---- the writer -----------------------------------------------------------------------
class _Writer:
    """Adds template-styled paragraphs to the document body or to a table cell."""

    def __init__(self, box, t: dict, width: int, dark: bool = False, side: bool = False):
        self.box, self.t, self.width, self.side = box, t, width, side
        self.in_cell = self.fresh = hasattr(box, "_tc")  # a new cell already holds one empty paragraph
        self.ink = "FFFFFF" if dark else t["ink"]
        self.muted = "D1D5DB" if dark else t["muted"]
        self.accent = _tint(t["accent"], 0.55) if dark else t["accent"]
        self.first_heading = True

    def para(self, align=None):
        if self.fresh:
            self.fresh = False
            p = self.box.paragraphs[0]
        else:
            p = self.box.add_paragraph()
        if align:
            p.alignment = align
        return p

    def keep(self, p):
        """Keep a heading or entry line on the same page as the line after it. Not inside a table cell: there Word
        keeps the whole row with what follows, and a two-column resume taller than a page jumps to page 2, leaving
        page 1 empty under the name."""
        if not self.in_cell:
            p.paragraph_format.keep_with_next = True

    def run(self, p, text, *, bold=False, italic=False, size=None, color=None, head=False, caps=False, small=False):
        r = p.add_run(str(text))
        r.bold, r.italic = bold, italic
        r.font.color.rgb = RGBColor.from_string(color or self.ink)
        if size:
            r.font.size = Pt(size)
        if head:
            r.font.name = self.t["head_font"]
        if caps:
            r.font.all_caps = True
        if small:
            r.font.small_caps = True
        return r

    def text(self, value, justify=False):
        p = self.para(WD_ALIGN_PARAGRAPH.JUSTIFY if justify and not self.side else None)
        self.run(p, value)
        return p

    def heading(self, title: str):
        t, kind = self.t, self.t["heading"]
        p = self.para()
        fmt = p.paragraph_format
        fmt.space_before = Pt(0 if self.first_heading and self.in_cell else t["gap"])
        fmt.space_after = Pt(4)
        self.keep(p)
        self.first_heading = False
        case = t["heading_case"]
        label = title.upper() if case == "upper" else title.title() if case == "title" else title.title()
        size = t["size"] + (3 if kind == "title" else 1)
        color = self.accent
        if kind == "band" and not self.side:
            _p_shade(p, t["accent"])
            fmt.left_indent = Pt(4)
            color = "FFFFFF"
        elif kind == "bar":
            _p_border(p, self.accent, ("left",), size=24)
        elif kind == "rule":
            _p_border(p, self.accent)
        elif kind == "boxed":
            _p_border(p, self.accent, ("top", "bottom"), size=4, space=2)
        elif kind == "underline":
            _p_border(p, _tint(self.accent, 0.6) if not self.side else self.accent, size=4)
        self.run(p, label, bold=True, size=size, color=color, head=True, small=case == "small")

    def bullet(self, value):
        p = self.para()
        fmt = p.paragraph_format
        fmt.left_indent, fmt.first_line_indent, fmt.space_after = Pt(13), Pt(-11), Pt(1.5)
        fmt.tab_stops.add_tab_stop(Pt(13))
        self.run(p, self.t["bullet"], color=self.accent)
        self.run(p, "\t" + str(value))

    def entry(self, left: str, right: str, first=True):
        """Title line with dates (first) or the company line with location (second)."""
        p = self.para()
        if first:
            p.paragraph_format.space_before = Pt(5)
        self.keep(p)
        if self.side:  # narrow column: one item per line
            self.run(p, left, bold=first, italic=not first, color=None if first else self.muted)
            if right:
                q = self.para()
                self.keep(q)
                self.run(q, right, color=self.muted, size=self.t["size"] - 1)
            return
        self.run(p, left, bold=first, italic=not first, color=None if first else self.muted)
        if right and self.t["dates"] == "inline":
            self.run(p, "  ·  " + right, color=self.muted, italic=not first)
        elif right:
            p.paragraph_format.tab_stops.add_tab_stop(self.width, WD_TAB_ALIGNMENT.RIGHT)
            self.run(p, "\t" + right, color=self.muted, italic=not first)


# ---- content --------------------------------------------------------------------------
def _dates(entry: dict) -> str:
    dates = pick(entry, "dates", "date", "period", "duration", "date_range", "years", "year", "graduation_date", "graduation_year")
    if dates:
        return str(dates)
    start, end = pick(entry, "start_date", "start", "from"), pick(entry, "end_date", "end", "to")
    return " – ".join(str(x) for x in (start, end) if x)


def _render_generic(w: _Writer, value):
    """Render a section whose structure we do not know, without dropping content."""
    if isinstance(value, dict):
        for k, v in value.items():
            if isinstance(v, (list, dict)):
                w.run(w.para(), str(k).replace("_", " ").title(), bold=True)
                _render_generic(w, v)
            else:
                p = w.para()
                w.run(p, f"{str(k).replace('_', ' ').title()}: ", bold=True)
                w.run(p, v)
    elif isinstance(value, list):
        for item in value:
            if isinstance(item, dict):
                scalars = [str(v) for v in item.values() if isinstance(v, (str, int, float)) and str(v).strip()]
                if scalars:
                    p = w.para()
                    w.run(p, scalars[0], bold=True)
                    if len(scalars) > 1:
                        w.run(p, " | " + " | ".join(scalars[1:]))
                for v in item.values():
                    if isinstance(v, list):
                        for sub in v:
                            w.bullet(sub if not isinstance(sub, dict) else ", ".join(str(x) for x in sub.values()))
            else:
                w.bullet(item)
    elif value not in (None, ""):
        w.text(value)


def _identity(info: dict, resume: dict) -> tuple[str, list[str]]:
    contact = pick(resume, "contact", "contact_info", default={})
    contact = contact if isinstance(contact, dict) else {}
    name = (f"{info.get('first_name', '')} {info.get('last_name', '')}".strip()
            or pick(resume, "name", "full_name") or pick(contact, "name") or "")
    location = ", ".join(x for x in (info.get("city"), info.get("state")) if x)
    parts = [info.get(k) or pick(contact, k) or pick(resume, k) for k in ("email", "phone")]
    parts += [location or pick(contact, "location") or pick(resume, "location")]
    parts += [info.get(k) or pick(contact, k) or pick(resume, k) for k in ("linkedin", "github", "website")]
    return str(name), [str(x) for x in parts if x]


def _page_width(doc) -> int:
    s = doc.sections[0]
    return s.page_width - s.left_margin - s.right_margin


def _header(doc, t: dict, name: str, headline: str | None, contact: list[str], style: str | None = None):
    """The name block. `contact` may be empty when a side column lists it instead."""
    style, width = style or t["header"], _page_width(doc)
    name = name.upper() if t["name_caps"] else name
    if style == "band":
        pad = 200
        cell = _table(doc, [width], [(pad, pad, pad, pad)], [t["accent"]])[0]
        w = _Writer(cell, t, width - 2 * pad * TWIP, dark=True)
        w.run(w.para(), name, bold=True, size=t["name_size"], color="FFFFFF", head=True)
        if headline:
            w.run(w.para(), headline, size=t["size"] + 1.5, color=_tint(t["accent"], 0.75))
        if contact:
            w.run(w.para(), "  |  ".join(contact), size=t["size"] - 0.5, color="FFFFFF")
        doc.add_paragraph().paragraph_format.space_after = Pt(0)
        return
    if style == "split" and contact:
        half = width // 2
        left, right = _table(doc, [width - half, half], [(0, 60, 0, 0), (60, 0, 0, 0)])
        w = _Writer(left, t, width - half)
        w.run(w.para(), name, bold=True, size=t["name_size"], color=t["accent"], head=True)
        if headline:
            w.run(w.para(), headline, size=t["size"] + 1, color=t["muted"])
        r = _Writer(right, t, half)
        for item in contact:
            r.run(r.para(WD_ALIGN_PARAGRAPH.RIGHT), item, size=t["size"] - 0.5, color=t["muted"])
        rule = doc.add_paragraph()
        _p_border(rule, t["accent"], size=8)
        return
    w = _Writer(doc, t, width)
    align = WD_ALIGN_PARAGRAPH.CENTER if style == "center" else None
    p = w.para(align)
    w.run(p, name, bold=True, size=t["name_size"], color=t["ink"] if t["heading"] != "title" else t["accent"], head=True)
    last = p
    if headline:
        last = w.para(align)
        w.run(last, headline, size=t["size"] + 1, color=t["accent"])
    if contact:
        last = w.para(align)
        w.run(last, "  |  ".join(contact), size=t["size"] - 0.5, color=t["muted"])
    if t["header_rule"]:
        last.paragraph_format.space_after = Pt(4)
        _p_border(last, t["ink"], size=8, space=4)


def _new_doc(t: dict, margin: float | None = None) -> Document:
    doc = Document()
    for section in doc.sections:
        section.top_margin = section.bottom_margin = Inches(margin or min(t["margin"], 0.7))
        section.left_margin = section.right_margin = Inches(margin or t["margin"])
    style = doc.styles["Normal"]
    style.font.name = t["font"]
    style.font.size = Pt(t["size"])
    style.font.color.rgb = RGBColor.from_string(t["ink"])
    style.paragraph_format.space_after = Pt(2)
    style.paragraph_format.space_before = Pt(0)
    style.paragraph_format.line_spacing = 1.05
    return doc


def _summary(w, resume):
    summary = pick(resume, "summary", "professional_summary", "profile", "objective")
    if summary:
        w.heading("Professional Summary")
        for para in _as_list(summary) if isinstance(summary, list) else [summary]:
            w.text(para, justify=True)


def _skills(w, resume):
    skills = pick(resume, "skills", "core_skills", "technical_skills", "core_competencies")
    if not skills:
        return
    w.heading("Skills")
    groups = skills.items() if isinstance(skills, dict) else None
    if groups is None and isinstance(skills, list) and skills and all(isinstance(s, dict) for s in skills):
        groups = [(pick(s, "category", "name", "group", "title", default=""),
                   pick(s, "items", "skills", "keywords", "list", default=[])) for s in skills]
    if groups is None:
        groups = [("", skills)]
    for category, items in groups:
        p = w.para()
        if w.side:  # category on its own line, items below
            if category:
                p.paragraph_format.space_before = Pt(3)
                w.run(p, str(category).replace("_", " "), bold=True)
                p = w.para()
            w.run(p, ", ".join(str(i) for i in _as_list(items)))
        else:
            if category:
                w.run(p, f"{str(category).replace('_', ' ')}: ", bold=True)
            w.run(p, ", ".join(str(i) for i in _as_list(items)))


def _experience(w, resume):
    experience = pick(resume, *EXPERIENCE_KEYS, default=[])
    if not experience:
        return
    w.heading("Professional Experience")
    for job in _as_list(experience):
        if not isinstance(job, dict):
            w.bullet(job)
            continue
        w.entry(str(pick(job, "title", "role", "position", "job_title", default="")), _dates(job))
        w.entry(str(pick(job, *COMPANY_KEYS, default="")), str(pick(job, "location", default="")), first=False)
        body = pick(job, "bullets", "responsibilities", "achievements", "highlights", "description", "details", "accomplishments")
        for bullet in _as_list(body):
            w.bullet(bullet)


def _education(w, resume):
    education = pick(resume, *EDUCATION_KEYS)
    if not education:
        return
    w.heading("Education")
    for edu in _as_list(education):
        if not isinstance(edu, dict):
            w.text(edu)
            continue
        degree = str(pick(edu, "degree", "qualification", "title", "program", default=""))
        field = pick(edu, "field", "major", "field_of_study")
        school = str(pick(edu, "school", "institution", "university", "college", default=""))
        location = str(pick(edu, "location", default=""))
        title = ", ".join(str(x) for x in (degree, field) if x) or school
        w.entry(title, _dates(edu))
        if school and school != title or location:
            w.entry(school if school != title else "", location, first=False)


def _certifications(w, resume):
    certs = pick(resume, "certifications", "certificates")
    if not certs:
        return
    w.heading("Certifications")
    for cert in _as_list(certs):
        if isinstance(cert, dict):
            cert = " – ".join(str(v) for v in cert.values() if isinstance(v, (str, int)) and str(v).strip())
        w.bullet(cert) if not w.side else w.text(cert)


def _extras(w, resume):
    projects = pick(resume, "projects")
    if projects:
        w.heading("Projects")
        _render_generic(w, projects)
    for key, value in resume.items():  # anything the prompt adds that we do not know about
        if str(key).lower().replace(" ", "_") not in KNOWN_KEYS and value not in (None, "", [], {}):
            w.heading(str(key).replace("_", " "))
            _render_generic(w, value)


def build_resume_docx(resume: dict, info: dict, path: Path, template: str | None = None) -> None:
    t = get_template(template)
    doc = _new_doc(t)
    name, contact = _identity(info, resume)
    headline = pick(resume, "headline", "title")
    width = _page_width(doc)
    if t["layout"] == "single":
        _header(doc, t, name, headline, contact)
        w = _Writer(doc, t, width)
        for part in (_summary, _skills, _experience, _extras, _education, _certifications):
            part(w, resume)
    else:
        _header(doc, t, name, headline, [])
        side_w = int(width * 0.31)
        fill = t["sidebar_fill"] or _tint(t["accent"], 0.9)
        pad = 200
        if t["layout"] == "sidebar":
            side, main = _table(doc, [side_w, width - side_w], [(pad, pad, pad, pad), (pad + 80, 0, 60, 0)], [fill, None])
        else:
            main, side = _table(doc, [width - side_w, side_w], [(0, pad + 80, 60, 0), (pad, pad, pad, pad)], [None, fill])
        s = _Writer(side, t, side_w - 2 * pad * TWIP, dark=t["sidebar_dark"], side=True)
        s.heading("Contact")
        for item in contact:
            s.run(s.para(), item, size=t["size"] - 0.5)
        for part in (_skills, _education, _certifications):
            part(s, resume)
        m = _Writer(main, t, width - side_w - (pad + 80) * TWIP)
        for part in (_summary, _experience, _extras):
            part(m, resume)
    doc.save(str(path))


def build_cover_docx(cover_letter: str, info: dict, resume: dict, path: Path, template: str | None = None) -> None:
    t = get_template(template)
    doc = _new_doc(t, margin=1.0)
    doc.styles["Normal"].font.size = Pt(t["size"] + 0.5)
    name, contact = _identity(info, resume)
    _header(doc, t, name, None, contact, style=t["header"] if t["layout"] == "single" else "left")
    doc.add_paragraph()
    doc.add_paragraph(date.today().strftime("%B %d, %Y").replace(" 0", " "))
    doc.add_paragraph()
    for block in re.split(r"\n\s*\n", cover_letter.strip()):
        p = doc.add_paragraph(block.strip())
        p.paragraph_format.space_after = Pt(10)
    doc.save(str(path))


def docx_to_pdf(docx_path: Path, pdf_path: Path) -> None:
    try:
        import pythoncom
        import win32com.client
    except ImportError:
        pythoncom = None
    if pythoncom:
        with _word_lock:  # Word automation is not safe to run concurrently
            pythoncom.CoInitialize()
            word = None
            try:
                word = win32com.client.DispatchEx("Word.Application")
                word.Visible = False
                word.DisplayAlerts = 0
                doc = word.Documents.Open(str(docx_path), ReadOnly=True, AddToRecentFiles=False)
                doc.SaveAs(str(pdf_path), FileFormat=17)  # 17 = wdFormatPDF
                doc.Close(False)
                return
            finally:
                if word is not None:
                    word.Quit()
                pythoncom.CoUninitialize()
    soffice = shutil.which("soffice") or shutil.which("libreoffice")
    if not soffice:
        raise RuntimeError("PDF conversion needs Microsoft Word or LibreOffice.")
    subprocess.run([soffice, "--headless", "--convert-to", "pdf", "--outdir", str(pdf_path.parent), str(docx_path)],
                   check=True, capture_output=True, timeout=180)
    produced = docx_path.with_suffix(".pdf")
    if produced != pdf_path:
        produced.replace(pdf_path)


SCREENSHOT = "job_screenshot.jpg"


def pack_folder(save_dir: str, profile_name: str, job: dict) -> Path:
    """The folder an application's files go to: <save dir>/<profile>/<date>_<company>_<title>."""
    if not save_dir:
        raise RuntimeError("Set the save directory in Settings first.")
    return Path(save_dir) / safe_name(profile_name) / (
        f"{date.today().isoformat()}_{safe_name(job.get('company'), 40)}_{safe_name(job.get('title'), 50)}")


def build_pack(*, save_dir: str, profile_name: str, info: dict, job: dict, resume: dict,
               cover_letter: str, template: str | None = None, folder: str | None = None) -> dict:
    """Write the full application pack and return {output_dir, resume_name, files, warnings}.
    `folder`: the application's folder when one was already made (the job page picture is saved first)."""
    folder = Path(folder) if folder else pack_folder(save_dir, profile_name, job)
    folder.mkdir(parents=True, exist_ok=True)
    person = safe_name(f"{info.get('first_name', '')} {info.get('last_name', '')}".strip() or profile_name)
    files = {
        "resume_docx": folder / f"{person}_Resume.docx",
        "resume_pdf": folder / f"{person}_Resume.pdf",
        "cover_docx": folder / f"{person}_Cover_Letter.docx",
        "cover_pdf": folder / f"{person}_Cover_Letter.pdf",
    }
    warnings = []
    build_resume_docx(resume, info, files["resume_docx"], template)
    build_cover_docx(cover_letter, info, resume, files["cover_docx"], template)
    for src, dst in (("resume_docx", "resume_pdf"), ("cover_docx", "cover_pdf")):
        try:
            docx_to_pdf(files[src], files[dst])
        except Exception as exc:
            warnings.append(f"PDF conversion failed for {files[src].name}: {exc}")
            files.pop(dst)

    (folder / "resume.json").write_text(json.dumps(resume, indent=2, ensure_ascii=False), encoding="utf-8")
    (folder / "cover_letter.txt").write_text(cover_letter, encoding="utf-8")
    (folder / "job_details.txt").write_text(
        f"Job link: {job.get('url', '')}\nTitle: {job.get('title', '')}\nCompany: {job.get('company', '')}\n"
        f"Location: {job.get('location', '')}\nSalary: {job.get('salary', '')}\n"
        f"Remote: {job.get('is_remote')}\nSource: {job.get('source', '')}\n\n"
        f"--- Job description ---\n{job.get('description', '')}\n", encoding="utf-8")
    if (folder / SCREENSHOT).is_file():
        files["jd_screenshot"] = folder / SCREENSHOT
    return {"output_dir": str(folder), "resume_name": files["resume_docx"].name,
            "files": {k: str(v) for k, v in files.items()}, "warnings": warnings}
