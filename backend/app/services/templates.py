"""Resume templates. Each one is a small spec that docgen.py renders into Word, and that the dashboard renders
into an HTML preview, so the preview and the file come from the same values.

Spec keys:
  font, head_font   body font and the font of the name and section headings (Windows / Word fonts)
  size, name_size   body and name size in points
  accent            colour of the headline and section headings; ink, muted: body and secondary text
  header            center | left | band (name on an accent band) | split (name left, contact right)
  header_rule       a line under the header
  name_caps         name in capitals
  heading           rule | boxed | underline | band | bar | caps | title
  heading_case      upper | title | small (small capitals)
  layout            single | sidebar | sidebar_right (contact, skills, education and certifications in a side column)
  sidebar_fill      side column colour (default: a light tint of the accent); sidebar_dark: white text in it
  bullet            bullet character; dates: right (right-aligned) | inline (after the title)
  gap               space before a section heading, in points; margin: page margins in inches
  ats               one column with plain text order, safest for applicant tracking systems
"""
import random


DEFAULT_ID = "modern"
# Templates that were removed: profiles and applications that used one get DEFAULT_ID.
REMOVED = ("classic",)

BASE = {
    "font": "Calibri", "head_font": "", "size": 10.5, "name_size": 20,
    "accent": "1F3A5F", "ink": "222222", "muted": "5F6368",
    "header": "center", "header_rule": False, "name_caps": False,
    "heading": "rule", "heading_case": "upper",
    "layout": "single", "sidebar_fill": "", "sidebar_dark": False,
    "bullet": "•", "dates": "right", "gap": 8, "margin": 0.7,
}

_TEMPLATES = [
    ("executive", "Executive", "Garamond, capital name, sections framed by fine lines.",
     {"font": "Garamond", "size": 11.5, "name_size": 24, "accent": "111111", "name_caps": True, "header_rule": True,
      "heading": "boxed", "gap": 11, "margin": 0.8}),
    ("modern", "Modern", "Left-aligned header, teal accent bars beside each section.",
     {"font": "Segoe UI", "size": 10, "accent": "0F766E", "header": "left", "heading": "bar", "bullet": "▪"}),
    ("minimal", "Minimal", "Arial in greys, no lines. Quiet and very easy to scan.",
     {"font": "Arial", "size": 10, "accent": "333333", "muted": "777777", "header": "left", "heading": "caps",
      "bullet": "–", "gap": 9}),
    ("corporate", "Corporate", "Blue band across the top, Cambria headings.",
     {"head_font": "Cambria", "accent": "1D4ED8", "header": "band"}),
    ("elegant", "Elegant", "Georgia with burgundy small capitals.",
     {"font": "Georgia", "size": 10, "name_size": 24, "accent": "7F1D1D", "heading": "underline", "heading_case": "small"}),
    ("developer", "Developer", "Monospaced headings, green accent, dates beside the title.",
     {"font": "Segoe UI", "head_font": "Consolas", "size": 10, "accent": "15803D", "header": "left", "heading": "caps",
      "bullet": "›", "dates": "inline"}),
    ("compact", "Compact", "Tight margins and small type to fit a long history on one page.",
     {"size": 9.5, "name_size": 17, "accent": "334155", "dates": "inline", "gap": 5, "margin": 0.5}),
    ("sidebar-navy", "Sidebar Navy", "Two columns: contact, skills and education in a pale blue side column.",
     {"accent": "1E3A8A", "header": "left", "heading": "caps", "layout": "sidebar"}),
    ("sidebar-slate", "Sidebar Slate", "Georgia, side column on the right.",
     {"font": "Georgia", "size": 10, "accent": "475569", "header": "left", "layout": "sidebar_right"}),
    ("bold-band", "Bold Band", "Section titles on solid orange bands.",
     {"font": "Arial", "size": 10, "accent": "C2410C", "header": "left", "heading": "band"}),
    ("academic", "Academic", "Times New Roman in black. Traditional and formal.",
     {"font": "Times New Roman", "size": 11, "name_size": 18, "accent": "000000", "ink": "000000", "muted": "333333",
      "header_rule": True}),
    ("creative", "Creative", "Century Gothic, violet band header and side bars.",
     {"font": "Century Gothic", "size": 9.5, "accent": "6D28D9", "header": "band", "heading": "bar"}),
    ("finance", "Finance", "Book Antiqua, dark green, framed section titles.",
     {"font": "Book Antiqua", "size": 10.5, "accent": "14532D", "name_caps": True, "heading": "boxed"}),
    ("startup", "Startup", "Trebuchet MS with large orange section titles.",
     {"font": "Trebuchet MS", "size": 10, "accent": "EA580C", "header": "left", "heading": "title", "heading_case": "title"}),
    ("healthcare", "Healthcare", "Name on the left, contact details on the right, calm blue.",
     {"accent": "0369A1", "header": "split", "heading": "underline"}),
    ("timeless", "Timeless", "Palatino with warm brown rules.",
     {"font": "Palatino Linotype", "accent": "78350F", "header_rule": True, "gap": 10}),
    ("clean-pro", "Clean Pro", "Verdana, steel blue small capitals, roomy.",
     {"font": "Verdana", "size": 9, "name_size": 18, "accent": "3F6E9A", "header": "left", "heading": "underline",
      "heading_case": "small", "gap": 10}),
    ("sidebar-dark", "Sidebar Dark", "Charcoal side column with white text, sky blue accents.",
     {"font": "Segoe UI", "size": 9.5, "accent": "0284C7", "header": "left", "heading": "caps", "layout": "sidebar",
      "sidebar_fill": "1F2937", "sidebar_dark": True}),
    ("nordic", "Nordic", "Corbel and Candara in muted blue-grey, generous spacing.",
     {"font": "Corbel", "head_font": "Candara", "size": 10.5, "accent": "5B6B7F", "header": "left", "heading": "caps",
      "bullet": "–", "gap": 13, "margin": 0.85}),
    ("crisp", "Crisp", "Tahoma, left header, cobalt underlined section titles.",
     {"font": "Tahoma", "size": 9.5, "accent": "1D4ED8", "header": "left", "heading": "underline"}),
    ("constantia", "Constantia", "Constantia serif, plum small capitals, a fine line under the name.",
     {"font": "Constantia", "size": 10.5, "name_size": 22, "accent": "6B21A8", "header_rule": True, "heading": "underline",
      "heading_case": "small"}),
    ("franklin", "Franklin", "Franklin Gothic, section titles on charcoal bands.",
     {"font": "Franklin Gothic Book", "head_font": "Franklin Gothic Medium", "size": 10, "accent": "374151", "header": "left",
      "heading": "band"}),
    ("gill-sans", "Gill Sans", "Gill Sans with teal titles; name left, contact right.",
     {"font": "Gill Sans MT", "size": 10.5, "accent": "0E7490", "header": "split", "heading": "title", "heading_case": "title"}),
    ("lucida", "Lucida", "Lucida Sans, indigo side bars, dates beside each title.",
     {"font": "Lucida Sans", "size": 9, "name_size": 18, "accent": "4338CA", "header": "left", "heading": "bar", "dates": "inline"}),
    ("bookman", "Bookman", "Bookman Old Style, capital name, wine-red framed titles.",
     {"font": "Bookman Old Style", "size": 10, "accent": "9F1239", "name_caps": True, "heading": "boxed", "margin": 0.75}),
    ("cambria-line", "Cambria Line", "Cambria, left header with a rule under it, charcoal section rules.",
     {"font": "Cambria", "size": 10.5, "accent": "1F2937", "header": "left", "header_rule": True}),
    ("engineered", "Engineered", "Bahnschrift headings, Segoe UI text, electric blue bars.",
     {"font": "Segoe UI", "head_font": "Bahnschrift", "size": 10, "accent": "2563EB", "header": "left", "heading": "bar"}),
    ("rockwell", "Rockwell", "Rockwell slab headings under a rust band.",
     {"head_font": "Rockwell", "accent": "9A3412", "header": "band", "heading": "caps"}),
    ("sidebar-forest", "Sidebar Forest", "Two columns with a pale green side column on the left.",
     {"accent": "166534", "header": "left", "heading": "caps", "layout": "sidebar"}),
    ("sidebar-plum", "Sidebar Plum", "Candara, dark plum side column with white text.",
     {"font": "Candara", "size": 10, "accent": "A21CAF", "header": "left", "heading": "caps", "layout": "sidebar",
      "sidebar_fill": "3B0764", "sidebar_dark": True}),
    ("sidebar-sand", "Sidebar Sand", "Garamond, warm sand side column on the right.",
     {"font": "Garamond", "size": 11, "accent": "92400E", "header": "left", "heading": "underline", "layout": "sidebar_right",
      "sidebar_fill": "F5EBDD"}),
    ("sidebar-teal", "Sidebar Teal", "Deep teal side column on the right with white text.",
     {"font": "Segoe UI", "size": 9.5, "accent": "0F766E", "header": "left", "heading": "caps", "layout": "sidebar_right",
      "sidebar_fill": "134E4A", "sidebar_dark": True}),
    ("consultant", "Consultant", "Cambria headings on graphite bands; name left, contact right.",
     {"head_font": "Cambria", "accent": "334155", "header": "split", "heading": "band"}),
    ("product", "Product", "Segoe UI with coral section titles, roomy.",
     {"font": "Segoe UI", "size": 10, "accent": "E11D48", "header": "left", "heading": "title", "heading_case": "title", "gap": 11}),
    ("analyst", "Analyst", "Arial, dense, dates beside the title, navy underlines.",
     {"font": "Arial", "size": 9.5, "name_size": 18, "accent": "1E40AF", "header": "split", "heading": "underline",
      "dates": "inline", "gap": 6, "margin": 0.55}),
    ("ivy", "Ivy", "Garamond, large name, dark green small capitals. Formal.",
     {"font": "Garamond", "size": 11.5, "name_size": 26, "accent": "14532D", "heading_case": "small", "header_rule": True,
      "margin": 0.85}),
    ("mono-tech", "Mono Tech", "Consolas headings in amber, dates beside the title.",
     {"font": "Segoe UI", "head_font": "Consolas", "size": 10, "accent": "B45309", "header": "left", "heading": "bar",
      "bullet": "›", "dates": "inline"}),
    ("calm", "Calm", "Calibri in sage green, no lines, gentle spacing.",
     {"size": 10.5, "accent": "4D7C0F", "muted": "6B7280", "header": "left", "heading": "caps", "bullet": "–", "gap": 12}),
    ("midnight", "Midnight", "Midnight blue band header with framed section titles.",
     {"font": "Segoe UI", "size": 10, "accent": "1E1B4B", "header": "band", "heading": "boxed"}),
    ("editorial", "Editorial", "Georgia, capital name, crimson underlined titles.",
     {"font": "Georgia", "size": 10, "name_size": 22, "accent": "B91C1C", "name_caps": True, "header": "left",
      "header_rule": True, "heading": "underline"}),
]

TEMPLATES = {}
for _id, _name, _desc, _over in _TEMPLATES:
    spec = {**BASE, **_over, "id": _id, "name": _name, "description": _desc}
    spec["head_font"] = spec["head_font"] or spec["font"]
    spec["ats"] = spec["layout"] == "single"
    TEMPLATES[_id] = spec


MODES = ("manual", "random")


def get(template_id: str | None) -> dict:
    """The template's spec; an unknown or removed id gives the default."""
    return TEMPLATES.get(template_id or "", TEMPLATES[DEFAULT_ID])


def pick(mode: str | None, chosen: str | None, previous: str | None) -> str:
    """The template for a new resume pack: the chosen one, or in random mode any other than the previous pack's."""
    if mode != "random":
        return get(chosen)["id"]
    return random.choice([t for t in TEMPLATES if t != previous] or list(TEMPLATES))


# Shown in previews until the profile has a generated resume.
SAMPLE_INFO = {"first_name": "Alex", "last_name": "Morgan", "email": "alex.morgan@email.com", "phone": "(555) 010-2030",
               "city": "Austin", "state": "TX", "linkedin": "linkedin.com/in/alexmorgan"}
SAMPLE_RESUME = {
    "headline": "Senior Software Engineer | Cloud Platforms and Data Pipelines",
    "summary": "Software engineer with broad experience building reliable web services and data platforms. Leads small teams "
               "through design, delivery and support, and works closely with product owners to ship features customers use.",
    "skills": {"Languages": ["Python", "TypeScript", "SQL", "Go"], "Cloud": ["AWS", "Docker", "Kubernetes", "Terraform"],
               "Data": ["PostgreSQL", "Kafka", "Airflow"]},
    "experience": [
        {"title": "Senior Software Engineer", "company": "Northwind Systems", "location": "Austin, TX",
         "start_date": "Mar 2021", "end_date": "Present",
         "bullets": ["Led the redesign of the order service, moving it to event-driven processing on Kafka and AWS.",
                     "Mentored four engineers and introduced design reviews that shortened delivery of new features.",
                     "Built deployment pipelines with Terraform and GitHub Actions used by every product team."]},
        {"title": "Software Engineer", "company": "Contoso Analytics", "location": "Dallas, TX",
         "start_date": "Jun 2017", "end_date": "Feb 2021",
         "bullets": ["Developed Python services that collect and clean data from partner systems.",
                     "Created Airflow workflows that replaced manual reporting for the finance team.",
                     "Improved PostgreSQL query performance for the customer dashboard."]},
        {"title": "Junior Developer", "company": "Fabrikam Web", "location": "Remote",
         "start_date": "Aug 2015", "end_date": "May 2017",
         "bullets": ["Built responsive front-end features in TypeScript for client websites."]},
    ],
    "education": [{"degree": "B.S.", "field": "Computer Science", "school": "University of Texas", "dates": "2011 – 2015"}],
    "certifications": ["AWS Certified Solutions Architect – Associate"],
}
