const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');

const EXCEL_FILE = path.join(__dirname, '..', 'Copy of BẢNG GIÁ NL CTY AN TÍN LỘC T7.2026.xls');
const OUTPUT_FILE = path.join(__dirname, '..', 'products.json');

const DEFAULT_COLUMNS = ['STT', 'TÊN SP', 'GIÁ LẺ', 'GIÁ 1 TH', 'GIÁ 3 TH', 'GIÁ 5 TH'];

const SKIP_CATEGORY_PATTERNS = [
  /^CÔNG TY/i,
  /^HOTLINE/i,
  /^KÍNH GỬI/i,
  /^GIÁ ĐÃ BAO GỒM/i
];

function normalizeCell(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function parseNumber(value) {
  if (typeof value === 'number') return value;
  const str = normalizeCell(value).replace(/[.,\s]/g, '');
  const num = parseFloat(str);
  return Number.isNaN(num) ? null : num;
}

function slugify(text) {
  return normalizeCell(text)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function isColumnHeaderRow(cells) {
  const joined = cells.map(normalizeCell).join(' ').toUpperCase();
  return joined.includes('STT') && (joined.includes('TÊN SP') || joined.includes('TEN SP'));
}

function isCategoryHeaderRow(cells) {
  const nonEmpty = cells.map(normalizeCell).filter(Boolean);
  if (nonEmpty.length === 0) return false;
  if (isColumnHeaderRow(cells)) return false;

  const first = normalizeCell(cells[0]);
  if (!first || /^\d+$/.test(first)) return false;
  if (SKIP_CATEGORY_PATTERNS.some((re) => re.test(first))) return false;

  const hasPrice = cells.some((c, i) => i > 1 && normalizeCell(c) && parseNumber(c) !== null);
  if (hasPrice) return false;

  const upper = first.toUpperCase();
  const hasZalo = upper.includes('ZALO');
  const isAllCaps = first === upper && /[A-ZÀ-Ỹ]/.test(first);

  return hasZalo || (isAllCaps && first.length > 5);
}

function isNoteRow(cells, section) {
  const first = normalizeCell(cells[0]);
  if (!first || isColumnHeaderRow(cells) || isCategoryHeaderRow(cells)) return false;
  if (/^\d+$/.test(first)) return false;
  if (!section || section.products.length > 0) return false;
  return cells.slice(1).every((c) => !normalizeCell(c));
}

function isDataRow(cells) {
  const stt = normalizeCell(cells[0]);
  const name = normalizeCell(cells[1]);
  return Boolean(stt && name && /^\d+$/.test(stt));
}

function extractColumns(cells) {
  const cols = cells.map(normalizeCell).filter(Boolean);
  return cols.length > 0 ? cols : DEFAULT_COLUMNS;
}

function cleanCategoryTitle(title) {
  return normalizeCell(title)
    .replace(/\s*-\s*ZALO\s+\d[\d\s]+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseRows(rows) {
  const sections = [];
  let currentSection = null;
  let currentColumns = [...DEFAULT_COLUMNS];

  for (const row of rows) {
    const cells = Array.isArray(row) ? row : [];
    const normalized = cells.map(normalizeCell);
    if (normalized.every((c) => !c)) continue;

    if (isColumnHeaderRow(normalized)) {
      currentColumns = extractColumns(normalized);
      // Chỉ cập nhật columns khi section chưa có SP — tránh ghi đè header cũ
      if (currentSection && currentSection.products.length === 0) {
        currentSection.columns = [...currentColumns];
      }
      continue;
    }

    if (isCategoryHeaderRow(normalized)) {
      const title = normalized.find((c) => c) || '';
      currentSection = {
        id: slugify(cleanCategoryTitle(title)),
        title,
        displayTitle: cleanCategoryTitle(title),
        note: '',
        columns: [...currentColumns],
        products: []
      };
      sections.push(currentSection);
      continue;
    }

    if (currentSection && isNoteRow(normalized, currentSection)) {
      currentSection.note = normalized[0];
      continue;
    }

    if (currentSection && isDataRow(normalized)) {
      const prices = normalized.slice(2);
      const priceMap = {};
      currentColumns.slice(2).forEach((col, i) => {
        priceMap[col] = parseNumber(prices[i]);
      });

          const name = normalized[1];
          const sectionId = slugify(cleanCategoryTitle(currentSection.title));
          currentSection.products.push({
            id: `${sectionId}-${normalized[0]}-${slugify(name)}`,
            stt: normalized[0],
            name,
            slug: slugify(name),
            image: null,
            hidden: false,
            priceRetail: parseNumber(prices[0]),
            prices: priceMap
          });
    }
  }

  return sections.filter((s) => s.products.length > 0);
}

function main() {
  const workbook = XLSX.readFile(EXCEL_FILE);
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  const sections = parseRows(rows);

  const data = {
    generatedAt: new Date().toISOString(),
    sourceFile: path.basename(EXCEL_FILE),
    company: 'CÔNG TY TNHH AN TÍN LỘC',
    hotline: '0839 865 869 - 0563 547 360',
    totalProducts: sections.reduce((sum, s) => sum + s.products.length, 0),
    sections
  };

  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(data, null, 2), 'utf8');
  console.log(`Đã tạo ${OUTPUT_FILE}`);
  console.log(`${sections.length} danh mục, ${data.totalProducts} sản phẩm`);
}

main();
