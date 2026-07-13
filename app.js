
const DEFAULT_COLUMNS = ['STT', 'TÊN SP', 'GIÁ LẺ', 'GIÁ 1 TH', 'GIÁ 3 TH', 'GIÁ 5 TH'];
const SKIP_CATEGORY_PATTERNS = [/^CÔNG TY/i, /^HOTLINE/i, /^KÍNH GỬI/i, /^GIÁ ĐÃ BAO GỒM/i];

const CATEGORY_COLORS = [
  ['#1e3a5f','#2d5a87'], ['#7b2d8e','#9b59b6'], ['#c0392b','#e74c3c'],
  ['#d35400','#e67e22'], ['#27ae60','#2ecc71'], ['#2980b9','#3498db'],
  ['#8e44ad','#a569bd'], ['#16a085','#1abc9c'], ['#2c3e50','#34495e'],
  ['#e85d04','#f48c06']
];

const ADMIN_SESSION_KEY = 'banggia_admin_session';
const DRAFT_STORAGE_KEY = 'banggia_catalog_draft';
const CAT_COLLAPSED_KEY = 'banggia_cat_collapsed';

let catalogData = null;
let baseCatalogData = null;
let adminConfig = { adminPassword: 'admin123' };
let currentView = 'grid';
let searchQuery = '';
let editingProduct = null;
let editingSectionId = null;
let isNewProduct = false;
let pendingImage = undefined;
let currentModalProduct = null;
let currentModalSection = null;
let currentModalSectionIndex = 0;

let firebaseAuth = null;
let firestore = null;
// let firebaseStorage = null;
let cloudInitialized = false;

const catalog = document.getElementById('catalog');
const loadingState = document.getElementById('loadingState');
const toolbar = document.getElementById('toolbar');
const categoryNav = document.getElementById('categoryNav');
const searchInput = document.getElementById('searchInput');
const uploadPanel = document.getElementById('uploadPanel');
const uploadZone = document.getElementById('uploadZone');
const fileInput = document.getElementById('fileInput');
const errorMsg = document.getElementById('errorMsg');
const noResults = document.getElementById('noResults');
const modalOverlay = document.getElementById('modalOverlay');
const modalClose = document.getElementById('modalClose');

// ── Utilities ──

function normalizeCell(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function parseNumber(value) {
  if (typeof value === 'number') return value;
  const str = normalizeCell(value).replace(/[.,\s]/g, '');
  const num = parseFloat(str);
  return isNaN(num) ? null : num;
}

function formatPrice(value) {
  const num = typeof value === 'number' ? value : parseNumber(value);
  if (num === null) return 'Liên hệ';
  return num.toLocaleString('vi-VN') + 'đ';
}

function slugify(text) {
  return normalizeCell(text).toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function cleanCategoryTitle(title) {
  return normalizeCell(title)
    .replace(/\s*-\s*ZALO\s+\d[\d\s]+/gi, '')
    .replace(/\s+/g, ' ').trim();
}

function getCategoryColor(index) {
  return CATEGORY_COLORS[index % CATEGORY_COLORS.length];
}

function getPriceColumns(section) {
  const colNames = (section.columns || DEFAULT_COLUMNS).slice(2);
  if (!section.products.length) return colNames;
  const priceKeys = Object.keys(section.products[0].prices || {});
  if (!priceKeys.length) return colNames;
  const colsMatch = colNames.every(col => col in section.products[0].prices);
  return colsMatch ? colNames : priceKeys;
}

function getPrimaryPriceLabel(section) {
  return getPriceColumns(section)[0] || 'GIÁ LẺ';
}

// ── Cloud Sync (Firebase) ──

function isCloudEnabled() {
  return Boolean(adminConfig.cloud?.enabled && adminConfig.cloud?.firebase?.projectId);
}

function isCloudReady() {
  return cloudInitialized && isCloudEnabled();
}

function updateSyncBadge(state, text) {
  const badge = document.getElementById('syncBadge');
  if (!badge) return;
  badge.className = 'sync-badge visible ' + state;
  badge.textContent = text;
}

async function initCloud() {
  if (!isCloudEnabled()) {
    updateSyncBadge('offline', '☁️ Cloud: tắt');
    return false;
  }
  try {
    if (!firebase.apps.length) {
      firebase.initializeApp(adminConfig.cloud.firebase);
    }
    firebaseAuth = firebase.auth();
    firestore = firebase.firestore();
    // firebaseStorage = firebase.storage();
    cloudInitialized = true;
    updateSyncBadge('idle', '☁️ Cloud sẵn sàng');
    return true;
  } catch (err) {
    console.error('Firebase init error:', err);
    updateSyncBadge('error', '☁️ Lỗi cloud');
    return false;
  }
}

async function signInCloud() {
  if (!isCloudReady()) return;
  const { adminEmail, firebasePassword } = adminConfig.cloud;
  if (!adminEmail || !firebasePassword) {
    throw new Error('Thiếu adminEmail hoặc firebasePassword trong config.json');
  }
  if (firebaseAuth.currentUser) return;
  await firebaseAuth.signInWithEmailAndPassword(adminEmail, firebasePassword);
}

async function signOutCloud() {
  if (firebaseAuth?.currentUser) {
    await firebaseAuth.signOut();
  }
}

async function fetchCloudCatalog() {
  if (!isCloudReady()) return null;
  const doc = await firestore.collection('catalog').doc('main').get();
  return doc.exists ? doc.data() : null;
}

function refreshCatalogMeta() {
  if (!catalogData) return;
  catalogData.generatedAt = new Date().toISOString();
  catalogData.totalProducts = catalogData.sections.reduce(
    (sum, s) => sum + s.products.filter(p => !p.hidden).length, 0
  );
}

// --- CẤU HÌNH CLOUDINARY ---
const CLOUDINARY_CLOUD_NAME = 'xavvtq6z'; // VD: 'dxtjxxx'
const CLOUDINARY_UPLOAD_PRESET = 'banggia_preset'; // VD: 'banggia_preset'

async function uploadProductImage(productId, imageData) {
if (!imageData) return null;
// Nếu đã là link web (http) thay vì chuỗi base64 (data:image) thì giữ nguyên
if (!imageData.startsWith('data:')) return imageData;

// Cloudinary nhận trực tiếp chuỗi base64 mà không cần chuyển qua Blob
const formData = new FormData();
formData.append('file', imageData);
formData.append('upload_preset', CLOUDINARY_UPLOAD_PRESET);
formData.append('public_id', productId); // Đặt tên file trên cloud trùng với ID sản phẩm

const uploadUrl = `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`;

try {
const response = await fetch(uploadUrl, {
  method: 'POST',
  body: formData
});

if (!response.ok) {
  throw new Error('Upload Cloudinary thất bại');
}

const data = await response.json();
return data.secure_url; // Trả về link ảnh HTTPS an toàn

} catch (err) {
console.error('Lỗi Cloudinary:', err);
throw new Error('Không thể tải ảnh lên Cloudinary. Kiểm tra lại Cloud Name và Preset.');
}
}

async function saveCloudCatalog(data) {
  if (!isCloudReady()) return;
  await signInCloud();
  const payload = JSON.parse(JSON.stringify(data));
  await firestore.collection('catalog').doc('main').set(payload);
}

async function persistCatalogChange(successMessage) {
  if (!catalogData) return false;

  refreshCatalogMeta();
  saveDraft();

  if (!isCloudReady() || !isAdminLoggedIn()) {
    if (successMessage) showToast(successMessage + ' (chỉ lưu trên máy này — bật Cloud để khách thấy)');
    return false;
  }

  try {
    updateSyncBadge('saving', '☁️ Đang lưu...');
    await saveCloudCatalog(catalogData);
    updateSyncBadge('saved', '☁️ Đã cập nhật');
    if (successMessage) showToast(successMessage);
    setTimeout(() => {
      if (isAdminLoggedIn()) updateSyncBadge('idle', '☁️ Cloud sẵn sàng');
    }, 2500);
    return true;
  } catch (err) {
    console.error('Cloud save error:', err);
    updateSyncBadge('error', '☁️ Lỗi lưu');
    showToast('Lỗi đồng bộ cloud: ' + err.message);
    return false;
  }
}

function pickNewerCatalog(a, b) {
  if (!a) return b;
  if (!b) return a;
  const timeA = a.generatedAt || '';
  const timeB = b.generatedAt || '';
  return timeA >= timeB ? a : b;
}

function getProductInitials(name) {
  const words = normalizeCell(name).split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return (words[0] || '?').slice(0, 2).toUpperCase();
}

function getImagePaths(product) {
  const slug = product.slug || slugify(product.name);
  const exts = ['webp', 'jpg', 'jpeg', 'png'];
  return exts.map(ext => `images/${slug}.${ext}`);
}

function getProductImageSrc(product) {
  if (product.image) return product.image;
  return null;
}

function ensureProductIds(data) {
  data.sections.forEach(section => {
    section.products.forEach((product, idx) => {
      if (!product.id) {
        product.id = `${section.id}-${product.stt || idx + 1}-${product.slug || slugify(product.name)}`;
      }
      if (product.hidden === undefined) product.hidden = false;
      if (product.image === undefined) product.image = null;
    });
  });
  data.totalProducts = data.sections.reduce((sum, s) => sum + s.products.filter(p => !p.hidden).length, 0);
  return data;
}

function createImageElement(product, sectionIndex, className) {
  const customSrc = getProductImageSrc(product);
  if (customSrc) {
    const img = document.createElement('img');
    img.className = className || '';
    img.alt = product.name;
    img.loading = 'lazy';
    img.src = customSrc;
    img.onerror = () => img.replaceWith(createPlaceholder(product, sectionIndex));
    return img;
  }

  const img = document.createElement('img');
  img.className = className || '';
  img.alt = product.name;
  img.loading = 'lazy';

  const paths = getImagePaths(product);
  let pathIndex = 0;

  function tryNext() {
    if (pathIndex < paths.length) {
      img.src = paths[pathIndex++];
    } else {
      img.replaceWith(createPlaceholder(product, sectionIndex));
    }
  }

  img.onerror = tryNext;
  tryNext();
  return img;
}

function createPlaceholder(product, sectionIndex) {
  const [c1, c2] = getCategoryColor(sectionIndex);
  const div = document.createElement('div');
  div.className = 'card-placeholder';
  div.style.background = `linear-gradient(135deg, ${c1}, ${c2})`;
  div.innerHTML = `${getProductInitials(product.name)}<span>Chưa có ảnh</span>`;
  return div;
}

// ── Excel Parser ──

function isColumnHeaderRow(cells) {
  const joined = cells.map(normalizeCell).join(' ').toUpperCase();
  return joined.includes('STT') && (joined.includes('TÊN SP') || joined.includes('TEN SP'));
}

function isCategoryHeaderRow(cells) {
  const nonEmpty = cells.map(normalizeCell).filter(Boolean);
  if (!nonEmpty.length || isColumnHeaderRow(cells)) return false;
  const first = normalizeCell(cells[0]);
  if (!first || /^\d+$/.test(first)) return false;
  if (SKIP_CATEGORY_PATTERNS.some(re => re.test(first))) return false;
  const hasPrice = cells.some((c, i) => i > 1 && normalizeCell(c) && parseNumber(c) !== null);
  if (hasPrice) return false;
  const upper = first.toUpperCase();
  return upper.includes('ZALO') || (first === upper && /[A-ZÀ-Ỹ]/.test(first) && first.length > 5);
}

function isNoteRow(cells, section) {
  const first = normalizeCell(cells[0]);
  if (!first || isColumnHeaderRow(cells) || isCategoryHeaderRow(cells)) return false;
  if (/^\d+$/.test(first)) return false;
  if (!section || section.products.length > 0) return false;
  return cells.slice(1).every(c => !normalizeCell(c));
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

function parseRows(rows) {
  const sections = [];
  let currentSection = null;
  let currentColumns = [...DEFAULT_COLUMNS];

  for (const row of rows) {
    const cells = Array.isArray(row) ? row : [];
    const normalized = cells.map(normalizeCell);
    if (normalized.every(c => !c)) continue;

    if (isColumnHeaderRow(normalized)) {
      currentColumns = extractColumns(normalized);
      if (currentSection && currentSection.products.length === 0) {
        currentSection.columns = [...currentColumns];
      }
      continue;
    }

    if (isCategoryHeaderRow(normalized)) {
      const title = normalized.find(c => c) || '';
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

  return sections.filter(s => s.products.length > 0);
}

function buildCatalogData(sections, sourceFile) {
  return {
    generatedAt: new Date().toISOString(),
    sourceFile: sourceFile || 'upload',
    company: 'CÔNG TY TNHH AN TÍN LỘC',
    hotline: '0839 865 869 - 0563 547 360',
    totalProducts: sections.reduce((sum, s) => sum + s.products.length, 0),
    sections
  };
}

// ── Render ──

function filterSections(sections) {
  let result = sections;

  if (!isAdminLoggedIn()) {
    result = result.map(section => ({
      ...section,
      products: section.products.filter(p => !p.hidden)
    })).filter(s => s.products.length > 0);
  }

  if (!searchQuery) return result;
  const q = searchQuery.toLowerCase();
  return result
    .map(section => ({
      ...section,
      products: section.products.filter(p =>
        p.name.toLowerCase().includes(q) ||
        section.displayTitle.toLowerCase().includes(q)
      )
    }))
    .filter(s => s.products.length > 0);
}

function findProductById(productId) {
  for (const section of catalogData.sections) {
    const product = section.products.find(p => p.id === productId);
    if (product) return { product, section };
  }
  return null;
}

function renderCatalog() {
  if (!catalogData) return;

  const filtered = filterSections(catalogData.sections);
  catalog.innerHTML = '';

  if (filtered.length === 0) {
    noResults.classList.add('visible');
    return;
  }
  noResults.classList.remove('visible');

  if (currentView === 'grid') {
    filtered.forEach((section, si) => {
      const sectionEl = document.createElement('section');
      sectionEl.className = 'category-section';
      sectionEl.id = 'cat-' + section.id;

      const header = document.createElement('div');
      header.className = 'category-header';
      header.innerHTML = `
        <h2>${section.displayTitle}</h2>
        <span class="count">${section.products.length} SP</span>
      `;
      sectionEl.appendChild(header);

      if (section.note) {
        const note = document.createElement('p');
        note.className = 'category-note';
        note.textContent = section.note;
        sectionEl.appendChild(note);
      }

      const grid = document.createElement('div');
      grid.className = 'product-grid';

      section.products.forEach(product => {
        const card = document.createElement('article');
        card.className = 'product-card' + (isAdminLoggedIn() ? ' admin-card' : '');
        if (product.hidden) card.classList.add('is-hidden');

        card.addEventListener('click', () => openModal(product, section, si));

        if (isAdminLoggedIn()) {
          const editBtn = document.createElement('button');
          editBtn.className = 'card-edit-btn';
          editBtn.textContent = '✏️';
          editBtn.title = 'Chỉnh sửa';
          editBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            openEditModal(product, section);
          });
          card.appendChild(editBtn);
        }

        const imgWrap = document.createElement('div');
        imgWrap.className = 'card-image';
        imgWrap.appendChild(createImageElement(product, si));

        const body = document.createElement('div');
        body.className = 'card-body';
        body.innerHTML = `
          <div class="card-name">${escapeHtml(product.name)}</div>
          <div class="card-price">
            ${formatPrice(product.priceRetail)}
            <small> / Sản phẩm ${escapeHtml(getPrimaryPriceLabel(section))}</small>
          </div>
        `;

        card.appendChild(imgWrap);
        card.appendChild(body);
        grid.appendChild(card);
      });

      sectionEl.appendChild(grid);
      catalog.appendChild(sectionEl);
    });
  } else {
    filtered.forEach(section => {
      const wrap = document.createElement('div');
      wrap.className = 'section-table';

      const title = document.createElement('div');
      title.className = 'section-title';
      title.textContent = section.title;
      wrap.appendChild(title);

      const table = document.createElement('table');
      table.className = 'data-table';

      const columns = section.columns.length ? section.columns : DEFAULT_COLUMNS;
      const priceCols = getPriceColumns(section);
      const thead = document.createElement('thead');
      const headerRow = document.createElement('tr');
      columns.slice(0, 2).forEach(col => {
        const th = document.createElement('th');
        th.textContent = col;
        headerRow.appendChild(th);
      });
      priceCols.forEach(col => {
        const th = document.createElement('th');
        th.textContent = col;
        headerRow.appendChild(th);
      });
      thead.appendChild(headerRow);
      table.appendChild(thead);

      const tbody = document.createElement('tbody');
      section.products.forEach(product => {
        const tr = document.createElement('tr');
        const tdStt = document.createElement('td');
        tdStt.textContent = product.stt;
        tr.appendChild(tdStt);

        const tdName = document.createElement('td');
        tdName.className = 'name';
        tdName.textContent = product.name;
        tr.appendChild(tdName);

        priceCols.forEach(col => {
          const td = document.createElement('td');
          td.className = 'price';
          td.textContent = formatPrice(product.prices[col]).replace('đ', '');
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);

      const scrollWrap = document.createElement('div');
      scrollWrap.className = 'table-scroll-wrap';
      scrollWrap.appendChild(table);
      wrap.appendChild(scrollWrap);
      catalog.appendChild(wrap);
    });
  }
}

function renderCategoryNav() {
  if (!catalogData) return;
  categoryNav.innerHTML = '';

  const allChip = document.createElement('button');
  allChip.className = 'cat-chip active';
  allChip.textContent = 'Tất cả';
  allChip.addEventListener('click', () => {
    document.querySelectorAll('.cat-chip').forEach(c => c.classList.remove('active'));
    allChip.classList.add('active');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  categoryNav.appendChild(allChip);

  catalogData.sections.forEach(section => {
    const chip = document.createElement('button');
    chip.className = 'cat-chip';
    chip.textContent = section.displayTitle;
    chip.addEventListener('click', () => {
      document.querySelectorAll('.cat-chip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      const el = document.getElementById('cat-' + section.id);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    categoryNav.appendChild(chip);
  });
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function updateStats() {
  if (!catalogData) return;
  const visibleCount = catalogData.sections.reduce(
    (sum, s) => sum + s.products.filter(p => !p.hidden).length, 0
  );
  document.getElementById('totalProducts').textContent = isAdminLoggedIn()
    ? catalogData.sections.reduce((sum, s) => sum + s.products.length, 0)
    : visibleCount;
  document.getElementById('totalCategories').textContent = catalogData.sections.length;
  document.getElementById('companyName').textContent = catalogData.company || 'An Tín Lộc';
  document.getElementById('companyHotline').textContent =
    'Nguyên liệu pha chế — Hotline/Zalo: ' + (catalogData.hotline || '0839 865 869');
}

function loadCatalog(data, options = {}) {
  catalogData = ensureProductIds(JSON.parse(JSON.stringify(data)));
  if (options.isBase) baseCatalogData = JSON.parse(JSON.stringify(catalogData));
  loadingState.style.display = 'none';
  toolbar.style.display = 'flex';
  updateStats();
  renderCategoryNav();
  renderCatalog();
  updateAdminUI();
}

// ── Modal ──

function openModal(product, section, sectionIndex) {
  currentModalProduct = product;
  currentModalSection = section;
  currentModalSectionIndex = sectionIndex;

  document.getElementById('modalCategory').textContent = section.displayTitle;
  document.getElementById('modalName').textContent = product.name;
  document.getElementById('modalPriceMain').innerHTML =
    formatPrice(product.priceRetail) + ' <small>/ SP (' + escapeHtml(getPrimaryPriceLabel(section)) + '</small>'+')';

  const modalImg = document.getElementById('modalImage');
  const wrap = document.getElementById('modalImageWrap');
  wrap.querySelectorAll('.card-placeholder').forEach(el => el.remove());

  const customSrc = getProductImageSrc(product);
  if (customSrc) {
    modalImg.style.display = '';
    modalImg.src = customSrc;
    modalImg.onerror = () => showModalPlaceholder(product, sectionIndex);
  } else {
    const paths = getImagePaths(product);
    let idx = 0;
    modalImg.style.display = '';
    modalImg.onerror = () => {
      if (idx < paths.length) {
        modalImg.src = paths[idx++];
      } else {
        modalImg.style.display = 'none';
        showModalPlaceholder(product, sectionIndex);
      }
    };
    modalImg.onload = () => wrap.querySelectorAll('.card-placeholder').forEach(el => el.remove());
    modalImg.src = paths[idx++];
  }

  const tbody = document.getElementById('modalPriceBody');
  tbody.innerHTML = '';
  getPriceColumns(section).forEach(col => {
    const val = product.prices[col];
    if (val === null || val === undefined) return;
  const tr = document.createElement('tr');
        tr.innerHTML = `<th>${escapeHtml(col)}</th><td>${formatPrice(val)} <span style="font-size: 0.85em; color: #6b7280; font-weight: 500;">/ SP</span></td>`;
        tbody.appendChild(tr);
  });

  document.getElementById('modalAdminActions').style.display = isAdminLoggedIn() ? 'block' : 'none';
  modalOverlay.classList.add('open');
  document.body.style.overflow = 'hidden';
}

function showModalPlaceholder(product, sectionIndex) {
  const wrap = document.getElementById('modalImageWrap');
  if (wrap.querySelector('.card-placeholder')) return;
  const placeholder = createPlaceholder(product, sectionIndex);
  placeholder.style.aspectRatio = '4/3';
  wrap.insertBefore(placeholder, document.getElementById('modalImage'));
}

function closeModal() {
  modalOverlay.classList.remove('open');
  document.body.style.overflow = '';
  const placeholder = document.getElementById('modalImageWrap').querySelector('.card-placeholder');
  if (placeholder) placeholder.remove();
}

modalClose.addEventListener('click', closeModal);
modalOverlay.addEventListener('click', e => { if (e.target === modalOverlay) closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

// ── Search ──

searchInput.addEventListener('input', e => {
  searchQuery = e.target.value.trim();
  renderCatalog();
});

// ── Category toggle ──

const btnCatToggle = document.getElementById('btnCatToggle');
const categoryPanel = document.getElementById('categoryPanel');

function setCategoryPanelCollapsed(collapsed) {
  categoryPanel.classList.toggle('collapsed', collapsed);
  btnCatToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  btnCatToggle.innerHTML = collapsed
    ? 'Danh mục <span class="toggle-icon">▼</span>'
    : 'Ẩn danh mục <span class="toggle-icon">▼</span>';
  localStorage.setItem(CAT_COLLAPSED_KEY, collapsed ? '1' : '0');
}

btnCatToggle.addEventListener('click', () => {
  setCategoryPanelCollapsed(!categoryPanel.classList.contains('collapsed'));
});

if (localStorage.getItem(CAT_COLLAPSED_KEY) === '1') {
  setCategoryPanelCollapsed(true);
}

// ── View toggle ──

document.getElementById('btnViewToggle').addEventListener('click', () => {
  currentView = currentView === 'grid' ? 'table' : 'grid';
  document.getElementById('btnViewToggle').textContent =
    currentView === 'grid' ? '📋 Bảng giá' : '🛍️ Catalog';
  renderCatalog();
});

// ── Upload (Admin) ──

document.getElementById('btnUpload').addEventListener('click', () => {
  uploadPanel.classList.toggle('open');
});

document.getElementById('btnImportExcel').addEventListener('click', () => {
  uploadPanel.classList.add('open');
  uploadPanel.scrollIntoView({ behavior: 'smooth' });
});

uploadZone.addEventListener('click', () => fileInput.click());
uploadZone.addEventListener('dragover', e => { e.preventDefault(); uploadZone.classList.add('dragover'); });
uploadZone.addEventListener('dragleave', () => uploadZone.classList.remove('dragover'));
uploadZone.addEventListener('drop', e => {
  e.preventDefault();
  uploadZone.classList.remove('dragover');
  if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
});
fileInput.addEventListener('change', e => { if (e.target.files[0]) handleFile(e.target.files[0]); });

function showError(msg) {
  errorMsg.textContent = msg;
  errorMsg.classList.add('visible');
}

function hideError() {
  errorMsg.classList.remove('visible');
}

function handleFile(file) {
  hideError();
  const ext = file.name.split('.').pop().toLowerCase();
  if (!['xlsx', 'xls', 'xlsm'].includes(ext)) {
    showError('Vui lòng chọn file Excel (.xlsx, .xls)');
    return;
  }

  const reader = new FileReader();
  reader.onload = async e => {
    try {
      const data = new Uint8Array(e.target.result);
      const workbook = XLSX.read(data, { type: 'array' });
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
      const sections = parseRows(rows);
      if (!sections.length) {
        showError('Không tìm thấy dữ liệu sản phẩm trong file.');
        return;
      }
      loadCatalog(buildCatalogData(sections, file.name));
      await persistCatalogChange('Đã import Excel & cập nhật!');
      uploadPanel.classList.remove('open');
    } catch (err) {
      showError('Không thể đọc file: ' + err.message);
    }
  };
  reader.readAsArrayBuffer(file);
}

// ── Admin Auth ──

function isAdminLoggedIn() {
  try {
    const session = JSON.parse(sessionStorage.getItem(ADMIN_SESSION_KEY));
    return session && session.exp > Date.now();
  } catch {
    return false;
  }
}

function setAdminSession() {
  sessionStorage.setItem(ADMIN_SESSION_KEY, JSON.stringify({ exp: Date.now() + 86400000 }));
  document.body.classList.add('is-admin');
}

function clearAdminSession() {
  sessionStorage.removeItem(ADMIN_SESSION_KEY);
  document.body.classList.remove('is-admin');
}

function updateAdminUI() {
  if (isAdminLoggedIn()) {
    document.body.classList.add('is-admin');
  } else {
    document.body.classList.remove('is-admin');
  }
  if (catalogData) {
    updateStats();
    renderCatalog();
  }
}

function openLoginModal() {
  document.getElementById('loginPassword').value = '';
  document.getElementById('loginError').classList.remove('visible');
  document.getElementById('loginOverlay').classList.add('open');
  document.getElementById('loginPassword').focus();
}

function closeLoginModal() {
  document.getElementById('loginOverlay').classList.remove('open');
}

document.getElementById('adminLoginFab').addEventListener('click', openLoginModal);
document.getElementById('loginCancel').addEventListener('click', closeLoginModal);
document.getElementById('loginOverlay').addEventListener('click', e => {
  if (e.target.id === 'loginOverlay') closeLoginModal();
});

document.getElementById('loginSubmit').addEventListener('click', async () => {
  const password = document.getElementById('loginPassword').value;
  const loginError = document.getElementById('loginError');
  if (password !== adminConfig.adminPassword) {
    loginError.textContent = 'Mật khẩu không đúng';
    loginError.classList.add('visible');
    return;
  }
  try {
    if (isCloudReady()) await signInCloud();
    setAdminSession();
    closeLoginModal();
    updateAdminUI();
    showToast(isCloudReady() ? 'Đăng nhập thành công! Cloud sync đã bật.' : 'Đăng nhập admin thành công!');
  } catch (err) {
    loginError.textContent = 'Lỗi đăng nhập cloud: ' + err.message;
    loginError.classList.add('visible');
  }
});

document.getElementById('loginPassword').addEventListener('keydown', e => {
  if (e.key === 'Enter') document.getElementById('loginSubmit').click();
});

document.getElementById('btnLogout').addEventListener('click', async () => {
  try { await signOutCloud(); } catch { /* ignore */ }
  clearAdminSession();
  updateAdminUI();
  if (isCloudReady()) updateSyncBadge('idle', '☁️ Cloud sẵn sàng');
  showToast('Đã đăng xuất');
});

// ── Admin Save / Export / Import ──

function saveDraft() {
  if (!catalogData || !isAdminLoggedIn()) return;
  try {
    localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(catalogData));
  } catch (e) {
    showToast('Cảnh báo: Dữ liệu quá lớn, hãy xuất JSON ngay!');
  }
}

function exportCatalogJson() {
  if (!catalogData) return;
  catalogData.generatedAt = new Date().toISOString();
  catalogData.totalProducts = catalogData.sections.reduce(
    (sum, s) => sum + s.products.filter(p => !p.hidden).length, 0
  );
  const blob = new Blob([JSON.stringify(catalogData, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'products.json';
  a.click();
  URL.revokeObjectURL(url);
  saveDraft();
  showToast(isCloudReady()
    ? 'Đã tải backup JSON (cloud đã tự đồng bộ)'
    : 'Đã tải products.json! Upload lên GitHub để khách thấy thay đổi.');
}

document.getElementById('btnExportJson').addEventListener('click', exportCatalogJson);

document.getElementById('btnImportJson').addEventListener('click', () => {
  document.getElementById('jsonImportInput').click();
});

document.getElementById('jsonImportInput').addEventListener('change', e => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async ev => {
    try {
      const data = JSON.parse(ev.target.result);
      if (!data.sections) throw new Error('File JSON không hợp lệ');
      loadCatalog(data);
      await persistCatalogChange('Đã nhập JSON & cập nhật!');
    } catch (err) {
      showToast('Lỗi đọc JSON: ' + err.message);
    }
  };
  reader.readAsText(file);
  e.target.value = '';
});

document.getElementById('btnResetData').addEventListener('click', async () => {
  if (!baseCatalogData) {
    showToast('Không có dữ liệu gốc để khôi phục');
    return;
  }
  if (!confirm('Khôi phục dữ liệu gốc từ products.json? Mọi thay đổi sẽ mất.')) return;
  loadCatalog(JSON.parse(JSON.stringify(baseCatalogData)));
  localStorage.removeItem(DRAFT_STORAGE_KEY);
  await persistCatalogChange('Đã khôi phục dữ liệu gốc');
});

// ── Edit Product ──

function compressImage(file, maxWidth = 800, quality = 0.75) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = e => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let w = img.width;
        let h = img.height;
        if (w > maxWidth) {
          h = Math.round(h * maxWidth / w);
          w = maxWidth;
        }
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function buildExtraPriceFields(section) {
  const container = document.getElementById('editPricesExtra');
  container.innerHTML = '';
  const primaryLabel = getPrimaryPriceLabel(section);
  getPriceColumns(section).filter(col => col !== primaryLabel).forEach(col => {
    const div = document.createElement('div');
    div.className = 'form-group';
    div.innerHTML = `
      <label>${escapeHtml(col)} (đ)</label>
      <input type="number" data-price-col="${escapeHtml(col)}" min="0" step="1000" class="extra-price-input">
    `;
    container.appendChild(div);
  });
}

function populateCategorySelect(selectedId) {
  const select = document.getElementById('editCategory');
  select.innerHTML = '';
  catalogData.sections.forEach(section => {
    const opt = document.createElement('option');
    opt.value = section.id;
    opt.textContent = section.displayTitle;
    if (section.id === selectedId) opt.selected = true;
    select.appendChild(opt);
  });
}

function updateEditImagePreview(src) {
  const preview = document.getElementById('editImagePreview');
  const hint = document.getElementById('imageUploadHint');
  const removeBtn = document.getElementById('btnRemoveImage');
  if (src) {
    preview.src = src;
    preview.style.display = 'block';
    hint.style.display = 'none';
    removeBtn.style.display = 'inline-flex';
  } else {
    preview.style.display = 'none';
    preview.src = '';
    hint.style.display = 'block';
    removeBtn.style.display = 'none';
  }
}

function openEditModal(product, section, isNew = false) {
  if (!isAdminLoggedIn()) return;
  isNewProduct = isNew;
  editingProduct = product;
  editingSectionId = section.id;
  pendingImage = undefined;

  document.getElementById('editModalTitle').textContent = isNew ? 'Thêm sản phẩm mới' : 'Chỉnh sửa sản phẩm';
  document.getElementById('editDelete').style.display = isNew ? 'none' : 'inline-flex';
  document.getElementById('editCategoryGroup').style.display = isNew ? 'block' : 'none';

  populateCategorySelect(section.id);
  document.getElementById('editName').value = product.name || '';
  document.getElementById('editPriceRetailLabel').textContent =
    getPrimaryPriceLabel(section) + ' (đ)';
  document.getElementById('editPriceRetail').value = product.priceRetail ?? '';
  document.getElementById('editHidden').checked = !!product.hidden;

  buildExtraPriceFields(section);
  document.querySelectorAll('.extra-price-input').forEach(input => {
    const col = input.dataset.priceCol;
    input.value = product.prices && product.prices[col] != null ? product.prices[col] : '';
  });

  updateEditImagePreview(product.image || null);
  document.getElementById('editOverlay').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeEditModal() {
  document.getElementById('editOverlay').classList.remove('open');
  document.body.style.overflow = '';
  editingProduct = null;
  pendingImage = undefined;
}

document.getElementById('editCancel').addEventListener('click', closeEditModal);
document.getElementById('editOverlay').addEventListener('click', e => {
  if (e.target.id === 'editOverlay') closeEditModal();
});

document.getElementById('imageUploadArea').addEventListener('click', () => {
  document.getElementById('editImageInput').click();
});

document.getElementById('editImageInput').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) {
    showToast('Ảnh quá lớn! Tối đa 5MB');
    return;
  }
  try {
    pendingImage = await compressImage(file);
    updateEditImagePreview(pendingImage);
  } catch {
    showToast('Không thể xử lý ảnh');
  }
  e.target.value = '';
});

document.getElementById('btnRemoveImage').addEventListener('click', () => {
  pendingImage = null;
  updateEditImagePreview(null);
});

document.getElementById('editForm').addEventListener('submit', async e => {
  e.preventDefault();
  if (!editingProduct || !catalogData) return;

  const name = document.getElementById('editName').value.trim();
  if (!name) {
    showToast('Vui lòng nhập tên sản phẩm');
    return;
  }

  let targetSection = catalogData.sections.find(s => s.id === editingSectionId);
  if (isNewProduct) {
    const catId = document.getElementById('editCategory').value;
    targetSection = catalogData.sections.find(s => s.id === catId);
    if (!targetSection) return;
  }

  const priceRetail = parseNumber(document.getElementById('editPriceRetail').value);
  const prices = { ...(editingProduct.prices || {}) };
  const primaryLabel = getPrimaryPriceLabel(targetSection);
  prices[primaryLabel] = priceRetail;
  editingProduct.priceRetail = priceRetail;

  document.querySelectorAll('.extra-price-input').forEach(input => {
    const col = input.dataset.priceCol;
    prices[col] = parseNumber(input.value);
  });

  editingProduct.name = name;
  editingProduct.slug = slugify(name);
  editingProduct.hidden = document.getElementById('editHidden').checked;
  editingProduct.prices = prices;

  if (isNewProduct) {
    const maxStt = targetSection.products.reduce((m, p) => Math.max(m, parseInt(p.stt) || 0), 0);
    editingProduct.stt = String(maxStt + 1);
    editingProduct.id = `${targetSection.id}-${editingProduct.stt}-${editingProduct.slug}`;
    targetSection.products.push(editingProduct);
  }

  if (pendingImage !== undefined) {
    if (pendingImage === null) {
      editingProduct.image = null;
    } else if (pendingImage.startsWith('data:')) {
      try {
        showToast('Đang upload ảnh...');
        editingProduct.image = await uploadProductImage(editingProduct.id, pendingImage);
      } catch (err) {
        showToast('Lỗi upload ảnh: ' + err.message + ' — lưu sản phẩm không kèm ảnh cloud.');
        editingProduct.image = null;
      }
    } else {
      editingProduct.image = pendingImage;
    }
  }

  await persistCatalogChange(isNewProduct ? 'Đã thêm sản phẩm!' : 'Đã lưu thay đổi!');
  closeEditModal();
  closeModal();
  updateStats();
  renderCategoryNav();
  renderCatalog();
});

document.getElementById('editDelete').addEventListener('click', async () => {
  if (!editingProduct || !confirm('Xóa sản phẩm này?')) return;
  const section = catalogData.sections.find(s => s.id === editingSectionId);
  if (section) {
    section.products = section.products.filter(p => p.id !== editingProduct.id);
  }
  await persistCatalogChange('Đã xóa sản phẩm');
  closeEditModal();
  closeModal();
  updateStats();
  renderCategoryNav();
  renderCatalog();
});

document.getElementById('btnAddProduct').addEventListener('click', () => {
  if (!catalogData || !catalogData.sections.length) return;
  const section = catalogData.sections[0];
  const newProduct = {
    id: 'new-' + Date.now(),
    stt: '0',
    name: '',
    slug: '',
    image: null,
    hidden: false,
    priceRetail: null,
    prices: { 'GIÁ LẺ': null, 'GIÁ 1 TH': null, 'GIÁ 3 TH': null, 'GIÁ 5 TH': null }
  };
  openEditModal(newProduct, section, true);
});

document.getElementById('btnEditFromModal').addEventListener('click', () => {
  if (currentModalProduct && currentModalSection) {
    closeModal();
    openEditModal(currentModalProduct, currentModalSection);
  }
});

// ── Toast ──

let toastTimer = null;
function showToast(message) {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3500);
}

// ── Init ──

async function init() {
  try {
    const configRes = await fetch('config.json');
    if (configRes.ok) {
      adminConfig = await configRes.json();
    }
  } catch { /* use default password */ }

  await initCloud();

  if (isAdminLoggedIn()) {
    document.body.classList.add('is-admin');
    if (isCloudReady()) {
      try { await signInCloud(); } catch { /* will retry on save */ }
    }
  }

  let localData = null;
  try {
    const res = await fetch('products.json');
    if (res.ok) localData = await res.json();
  } catch { /* no local file */ }

  let cloudData = null;
  if (isCloudReady()) {
    try {
      cloudData = await fetchCloudCatalog();
    } catch (err) {
      console.warn('Cloud fetch failed:', err);
    }
  }

  if (!localData && !cloudData) {
    loadingState.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1">
        <path stroke-linecap="round" stroke-linejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"/>
      </svg>
      <p>Chưa có dữ liệu. Admin đăng nhập để import Excel hoặc JSON.</p>
    `;
    return;
  }

  const chosen = pickNewerCatalog(cloudData, localData);
  loadCatalog(chosen);
  if (localData) {
    baseCatalogData = JSON.parse(JSON.stringify(localData));
  }

  if (!cloudData && localData && isCloudReady() && isAdminLoggedIn()) {
    try {
      await saveCloudCatalog(catalogData);
      updateSyncBadge('saved', '☁️ Đã đẩy lên cloud');
    } catch { /* ignore */ }
  }
}

init();
