#!/usr/bin/env python3
"""Builds docs/package/StockFlow-Cloud-Documentation.docx from the 19 section
files in docs/package/. Needs python-docx (pip install python-docx).

Handles the Markdown these files use: headings, paragraphs, bullet and
numbered lists (two levels), tables, fenced code, **bold**, *italic*,
`code` and [links](...) (link text kept, address dropped for relative links).

    python3 scripts/build-docs-package.py
"""
import re
import sys
from datetime import date
from pathlib import Path

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt, RGBColor, Cm

ROOT = Path(__file__).resolve().parent.parent
PKG = ROOT / 'docs' / 'package'
OUT = PKG / 'StockFlow-Cloud-Documentation.docx'
BRAND = RGBColor(0x4F, 0x46, 0xE5)
INLINE = re.compile(r'(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\)|\*[^*\s][^*]*\*)')


def shade(cell, hex_fill):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement('w:shd')
    shd.set(qn('w:val'), 'clear')
    shd.set(qn('w:color'), 'auto')
    shd.set(qn('w:fill'), hex_fill)
    tc_pr.append(shd)


def add_inline(par, text, bold=False, size=None):
    for part in INLINE.split(text):
        if not part:
            continue
        if part.startswith('**') and part.endswith('**'):
            run = par.add_run(part[2:-2]); run.bold = True
        elif part.startswith('`') and part.endswith('`'):
            run = par.add_run(part[1:-1]); run.font.name = 'Consolas'
            run.font.size = Pt((size or 10) - 0.5); run.font.color.rgb = RGBColor(0x37, 0x30, 0xA3)
        elif part.startswith('[') and '](' in part:
            label, url = re.match(r'\[([^\]]+)\]\(([^)]+)\)', part).groups()
            run = par.add_run(label)
            run.font.color.rgb = BRAND
            if url.startswith('http'):
                par.add_run(f' ({url})').font.size = Pt(8)
        elif part.startswith('*') and part.endswith('*') and len(part) > 2:
            run = par.add_run(part[1:-1]); run.italic = True
        else:
            run = par.add_run(part)
        if bold:
            run.bold = True
        if size:
            run.font.size = Pt(size)


def add_table(doc, rows):
    cells = [[c.strip() for c in r.strip().strip('|').split('|')] for r in rows]
    header, body = cells[0], [r for r in cells[2:]]
    cols = len(header)
    table = doc.add_table(rows=1, cols=cols)
    table.style = 'Table Grid'
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    for i, h in enumerate(header):
        cell = table.rows[0].cells[i]
        cell.text = ''
        add_inline(cell.paragraphs[0], h, bold=True, size=8.5)
        shade(cell, 'E0E7FF')
    for r in body:
        row = table.add_row().cells
        for i in range(cols):
            row[i].text = ''
            add_inline(row[i].paragraphs[0], r[i] if i < len(r) else '', size=8.5)
    doc.add_paragraph()


def convert(doc, md, first):
    lines = md.splitlines()
    i = 0
    while i < len(lines):
        line = lines[i]
        if line.startswith('```'):
            code = []
            i += 1
            while i < len(lines) and not lines[i].startswith('```'):
                code.append(lines[i]); i += 1
            par = doc.add_paragraph()
            par.paragraph_format.left_indent = Cm(0.5)
            run = par.add_run('\n'.join(code))
            run.font.name = 'Consolas'; run.font.size = Pt(8)
            i += 1
            continue
        if line.startswith('|'):
            rows = []
            while i < len(lines) and lines[i].startswith('|'):
                rows.append(lines[i]); i += 1
            add_table(doc, rows)
            continue
        m = re.match(r'^(#{1,4}) (.*)', line)
        if m:
            level = len(m.group(1))
            if level == 1 and not first:
                doc.add_page_break()
            h = doc.add_heading(level=min(level, 3))
            add_inline(h, m.group(2))
            i += 1
            continue
        m = re.match(r'^(\s*)([-*]|\d+\.) (.*)', line)
        if m:
            indent = len(m.group(1)) // 2
            numbered = m.group(2)[0].isdigit()
            text = m.group(3)
            i += 1
            while i < len(lines) and re.match(r'^\s{2,}\S', lines[i]) and not re.match(r'^\s*([-*]|\d+\.) ', lines[i]):
                text += ' ' + lines[i].strip(); i += 1
            style = 'List Number' if numbered else 'List Bullet'
            if indent:
                style += ' 2'
            par = doc.add_paragraph(style=style)
            add_inline(par, text)
            continue
        if line.startswith('>'):
            par = doc.add_paragraph()
            par.paragraph_format.left_indent = Cm(0.8)
            add_inline(par, line.lstrip('> '))
            i += 1
            continue
        if not line.strip():
            i += 1
            continue
        text = line.strip()
        i += 1
        while i < len(lines) and lines[i].strip() and not re.match(r'^(#|\||```|\s*([-*]|\d+\.) |>)', lines[i]):
            text += ' ' + lines[i].strip(); i += 1
        add_inline(doc.add_paragraph(), text)


def main():
    files = sorted(p for p in PKG.glob('[0-9][0-9]-*.md'))
    if len(files) != 19:
        sys.exit(f'expected 19 section files, found {len(files)}')
    doc = Document()
    style = doc.styles['Normal']
    style.font.name = 'Calibri'; style.font.size = Pt(10)
    for sec in doc.sections:
        sec.left_margin = sec.right_margin = Cm(2)
        sec.top_margin = sec.bottom_margin = Cm(1.8)
    for name in ('Heading 1', 'Heading 2', 'Heading 3'):
        doc.styles[name].font.color.rgb = BRAND

    title = doc.add_paragraph(); title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = title.add_run('\n\n\nStockFlow Cloud'); run.bold = True; run.font.size = Pt(30); run.font.color.rgb = BRAND
    sub = doc.add_paragraph(); sub.alignment = WD_ALIGN_PARAGRAPH.CENTER
    sub.add_run('Documentation package - 19 sections').font.size = Pt(14)
    meta = doc.add_paragraph(); meta.alignment = WD_ALIGN_PARAGRAPH.CENTER
    meta.add_run(f'Multi-unit inventory and manufacturing SaaS\nHandover after Stage 11 - generated {date.today():%d %b %Y}').font.size = Pt(10)
    doc.add_page_break()

    doc.add_heading('Contents', level=1)
    for f in files:
        first_line = f.read_text(encoding='utf-8').splitlines()[0].lstrip('# ').strip()
        doc.add_paragraph(first_line, style='List Bullet')

    for f in files:
        convert(doc, f.read_text(encoding='utf-8'), first=False)

    doc.save(OUT)
    print(f'wrote {OUT.relative_to(ROOT)} ({len(files)} sections)')


if __name__ == '__main__':
    main()
