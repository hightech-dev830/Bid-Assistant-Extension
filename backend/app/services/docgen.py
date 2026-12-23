"""Deterministic document generation (no AI): resume/cover letter DOCX with python-docx,
PDF through Microsoft Word (falls back to LibreOffice when Word is unavailable)."""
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

from .resume_utils import COMPANY_KEYS, EXPERIENCE_KEYS, pick

_word_lock = threading.Lock()
KNOWN_KEYS = set(EXPERIENCE_KEYS) | {
    "name", "full_name", "contact", "contact_info", "email", "phone", "location", "linkedin", "github", "website",
    "headline", "title", "summary", "professional_summary", "profile", "objective",
    "skills", "core_skills", "technical_skills", "core_competencies",
    "education", "certifications", "certificates", "projects",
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


def _new_doc() -> Document:
    doc = Document()
    for section in doc.sections:
        section.top_margin = section.bottom_margin = Inches(0.6)
        section.left_margin = section.right_margin = Inches(0.7)
    style = doc.styles["Normal"]
    style.font.name = "Calibri"
    style.font.size = Pt(10.5)
    style.paragraph_format.space_after = Pt(2)
    style.paragraph_format.space_before = Pt(0)
    return doc


def _heading(doc, text: str):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(8)
    p.paragraph_format.space_after = Pt(3)
    run = p.add_run(text.upper())
    run.bold = True
    run.font.size = Pt(11)
    run.font.color.rgb = RGBColor(0x1F, 0x3A, 0x5F)
    borders = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    for attr, val in (("val", "single"), ("sz", "6"), ("space", "1"), ("color", "1F3A5F")):
        bottom.set(qn(f"w:{attr}"), val)
    borders.append(bottom)
    p._p.get_or_add_pPr().append(borders)


def _bullet(doc, text: str):
    p = doc.add_paragraph(str(text), style="List Bullet")
    p.paragraph_format.space_after = Pt(1)


def _split_line(doc, left: str, right: str, bold=True, italic=False):
    """Left text with right-aligned text on the same line (e.g. title ... dates)."""
    p = doc.add_paragraph()
    section = doc.sections[0]
    width = section.page_width - section.left_margin - section.right_margin
    p.paragraph_format.tab_stops.add_tab_stop(width, WD_TAB_ALIGNMENT.RIGHT)
    run = p.add_run(left)
    run.bold, run.italic = bold, italic
    if right:
        p.add_run("\t" + right).italic = italic
    return p


def _dates(entry: dict) -> str:
    dates = pick(entry, "dates", "date", "period", "duration", "date_range", "years", "year", "graduation_date", "graduation_year")
    if dates:
        return str(dates)
    start, end = pick(entry, "start_date", "start", "from"), pick(entry, "end_date", "end", "to")
    return " – ".join(str(x) for x in (start, end) if x)


def _render_generic(doc, value):
    """Render a section whose structure we do not know, without dropping content."""
    if isinstance(value, dict):
        for k, v in value.items():
            if isinstance(v, (list, dict)):
                doc.add_paragraph().add_run(str(k).replace("_", " ").title()).bold = True
                _render_generic(doc, v)
            else:
                p = doc.add_paragraph()
                p.add_run(f"{str(k).replace('_', ' ').title()}: ").bold = True
                p.add_run(str(v))
    elif isinstance(value, list):
        for item in value:
            if isinstance(item, dict):
                scalars = [str(v) for v in item.values() if isinstance(v, (str, int, float)) and str(v).strip()]
                if scalars:
                    p = doc.add_paragraph()
                    p.add_run(scalars[0]).bold = True
                    if len(scalars) > 1:
                        p.add_run(" | " + " | ".join(scalars[1:]))
                for v in item.values():
                    if isinstance(v, list):
                        for sub in v:
                            _bullet(doc, sub if not isinstance(sub, dict) else ", ".join(str(x) for x in sub.values()))
            else:
                _bullet(doc, item)
    elif value not in (None, ""):
        doc.add_paragraph(str(value))


def _header(doc, info: dict, resume: dict, headline: str | None):
    contact = pick(resume, "contact", "contact_info", default={})
    contact = contact if isinstance(contact, dict) else {}
    name = (f"{info.get('first_name', '')} {info.get('last_name', '')}".strip()
            or pick(resume, "name", "full_name") or pick(contact, "name") or "")
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run(str(name))
    run.bold = True
    run.font.size = Pt(20)
    if headline:
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = p.add_run(str(headline))
        run.font.size = Pt(11)
        run.font.color.rgb = RGBColor(0x1F, 0x3A, 0x5F)
    location = ", ".join(x for x in (info.get("city"), info.get("state")) if x)
    parts = [info.get(k) or pick(contact, k) or pick(resume, k) for k in ("email", "phone")]
    parts += [location or pick(contact, "location") or pick(resume, "location")]
    parts += [info.get(k) or pick(contact, k) or pick(resume, k) for k in ("linkedin", "github", "website")]
    line = "  |  ".join(str(x) for x in parts if x)
    if line:
        p = doc.add_paragraph(line)
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER


def build_resume_docx(resume: dict, info: dict, path: Path) -> None:
    doc = _new_doc()
    _header(doc, info, resume, pick(resume, "headline", "title"))

    summary = pick(resume, "summary", "professional_summary", "profile", "objective")
    if summary:
        _heading(doc, "Professional Summary")
        for para in _as_list(summary) if isinstance(summary, list) else [summary]:
            doc.add_paragraph(str(para)).alignment = WD_ALIGN_PARAGRAPH.JUSTIFY

    skills = pick(resume, "skills", "core_skills", "technical_skills", "core_competencies")
    if skills:
        _heading(doc, "Skills")
        groups = skills.items() if isinstance(skills, dict) else None
        if groups is None and isinstance(skills, list) and skills and all(isinstance(s, dict) for s in skills):
            groups = [(pick(s, "category", "name", "group", "title", default=""),
                       pick(s, "items", "skills", "keywords", "list", default=[])) for s in skills]
        if groups is not None:
            for category, items in groups:
                p = doc.add_paragraph()
                if category:
                    p.add_run(f"{str(category).replace('_', ' ')}: ").bold = True
                p.add_run(", ".join(str(i) for i in _as_list(items)))
        else:
            doc.add_paragraph(", ".join(str(s) for s in _as_list(skills)))

    experience = pick(resume, *EXPERIENCE_KEYS, default=[])
    if experience:
        _heading(doc, "Professional Experience")
        for job in _as_list(experience):
            if not isinstance(job, dict):
                _bullet(doc, job)
                continue
            title = pick(job, "title", "role", "position", "job_title", default="")
            company = pick(job, *COMPANY_KEYS, default="")
            _split_line(doc, str(title), _dates(job)).paragraph_format.space_before = Pt(5)
            _split_line(doc, str(company), str(pick(job, "location", default="")), bold=False, italic=True)
            body = pick(job, "bullets", "responsibilities", "achievements", "highlights", "description", "details", "accomplishments")
            for bullet in _as_list(body):
                _bullet(doc, bullet)

    projects = pick(resume, "projects")
    if projects:
        _heading(doc, "Projects")
        _render_generic(doc, projects)

    education = pick(resume, "education")
    if education:
        _heading(doc, "Education")
        for edu in _as_list(education):
            if not isinstance(edu, dict):
                doc.add_paragraph(str(edu))
                continue
            degree = pick(edu, "degree", "qualification", "title", "program", default="")
            field = pick(edu, "field", "major", "field_of_study")
            school = pick(edu, "school", "institution", "university", "college", default="")
            _split_line(doc, f"{degree}{', ' + str(field) if field else ''}", _dates(edu))
            _split_line(doc, str(school), str(pick(edu, "location", default="")), bold=False, italic=True)

    certs = pick(resume, "certifications", "certificates")
    if certs:
        _heading(doc, "Certifications")
        for cert in _as_list(certs):
            if isinstance(cert, dict):
                cert = " – ".join(str(v) for v in cert.values() if isinstance(v, (str, int)) and str(v).strip())
            _bullet(doc, cert)

    for key, value in resume.items():  # anything the prompt adds that we do not know about
        if str(key).lower().replace(" ", "_") not in KNOWN_KEYS and value not in (None, "", [], {}):
            _heading(doc, str(key).replace("_", " "))
            _render_generic(doc, value)
    doc.save(str(path))


def build_cover_docx(cover_letter: str, info: dict, resume: dict, path: Path) -> None:
    doc = _new_doc()
    doc.styles["Normal"].font.size = Pt(11)
    for section in doc.sections:
        section.top_margin = section.bottom_margin = Inches(1)
        section.left_margin = section.right_margin = Inches(1)
    _header(doc, info, resume, None)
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


def build_pack(*, save_dir: str, profile_name: str, info: dict, job: dict, resume: dict,
               cover_letter: str) -> dict:
    """Write the full application pack and return {output_dir, resume_name, files, warnings}."""
    if not save_dir:
        raise RuntimeError("Set the save directory in Settings first.")
    folder = Path(save_dir) / safe_name(profile_name) / (
        f"{date.today().isoformat()}_{safe_name(job.get('company'), 40)}_{safe_name(job.get('title'), 50)}")
    folder.mkdir(parents=True, exist_ok=True)
    person = safe_name(f"{info.get('first_name', '')} {info.get('last_name', '')}".strip() or profile_name)
    files = {
        "resume_docx": folder / f"{person}_Resume.docx",
        "resume_pdf": folder / f"{person}_Resume.pdf",
        "cover_docx": folder / f"{person}_Cover_Letter.docx",
        "cover_pdf": folder / f"{person}_Cover_Letter.pdf",
    }
    warnings = []
    build_resume_docx(resume, info, files["resume_docx"])
    build_cover_docx(cover_letter, info, resume, files["cover_docx"])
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
    return {"output_dir": str(folder), "resume_name": files["resume_docx"].name,
            "files": {k: str(v) for k, v in files.items()}, "warnings": warnings}
