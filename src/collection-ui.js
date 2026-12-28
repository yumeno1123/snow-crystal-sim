import { STAMP_CATALOG, getStampById } from './stamps.js?v=20261228-37';
import { createStampIconSvg } from './stamp-icons.js?v=20261228-37';
import { isSafeThumbnailUrl } from './gallery.js?v=20261228-37';

export function syncStampStatusPill(el, count) {
  if (!el) return;
  el.textContent = count > 0 ? `観測済み · ${count}回` : '未観測';
  el.dataset.collected = count > 0 ? 'true' : 'false';
}

export function formatStampMark(count) {
  if (count > 1) return `×${count}`;
  return count === 1 ? '済' : '未';
}

export function renderStageTriviaView(els, stamp, count) {
  els.stageTriviaTitle.textContent = stamp.name;
  syncStampStatusPill(els.stageTriviaStatus, count);
  els.stageTriviaBody.textContent = stamp.trivia;
  els.stageTriviaCond.textContent = stamp.conditionText;
}

export function renderStampDetailView(els, stampBook, stampId) {
  if (!els.stampDetailName) return;
  const stamp = getStampById(stampId);
  const record = stampBook.getRecord(stamp.id);
  const count = record ? record.count : 0;
  const isCollected = count > 0;

  els.stampDetailName.textContent = stamp.name;
  syncStampStatusPill(els.stampDetailStatus, count);
  els.stampDetailCond.textContent = stamp.conditionText;
  els.stampDetailTrivia.textContent = stamp.trivia;
  els.stampDetailHint.textContent = isCollected
    ? `条件：${stamp.hint}`
    : `ヒント：${stamp.hint}`;
  if (els.stampGrowBtn) {
    els.stampGrowBtn.textContent = isCollected ? 'もう一度育てる' : 'この条件で育てる';
  }
}

export function renderStampBookView(
  els,
  stampBook,
  selectedStampId,
  onSelectStamp,
  doc = document
) {
  if (!els.stampGrid || !els.stampCount) return;
  const collectedCount = stampBook.getCollectedCount();
  const totalCount = stampBook.getTotalCount();
  const isComplete = stampBook.isComplete();

  els.stampCount.textContent = isComplete
    ? `${collectedCount} / ${totalCount} 達成`
    : `${collectedCount} / ${totalCount}`;
  els.stampCount.dataset.complete = isComplete ? 'true' : 'false';
  if (els.headerStampCount) {
    els.headerStampCount.textContent = `${collectedCount}/${totalCount}`;
    els.headerStampCount.dataset.complete = isComplete ? 'true' : 'false';
  }

  els.stampGrid.innerHTML = '';
  for (const stamp of STAMP_CATALOG) {
    const record = stampBook.getRecord(stamp.id);
    const count = record ? record.count : 0;
    const isCollected = count > 0;
    const isSelected = stamp.id === selectedStampId;

    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'stamp-card';
    if (isCollected) btn.classList.add('is-collected');
    if (isSelected) btn.classList.add('is-selected');
    btn.dataset.stampId = stamp.id;
    btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    btn.setAttribute(
      'aria-label',
      `${stamp.name}（${isCollected ? `観測済み ${count}回` : '未観測'}）`
    );

    const iconWrap = doc.createElement('span');
    iconWrap.className = 'stamp-icon-wrap';
    iconWrap.appendChild(createStampIconSvg(stamp.id, doc));

    const textWrap = doc.createElement('span');
    textWrap.className = 'stamp-card-text';

    const nameEl = doc.createElement('span');
    nameEl.className = 'stamp-card-name';
    nameEl.textContent = stamp.name;

    const subEl = doc.createElement('span');
    subEl.className = 'stamp-card-sub';
    subEl.textContent = stamp.shortSub;

    textWrap.appendChild(nameEl);
    textWrap.appendChild(subEl);

    const badge = doc.createElement('span');
    badge.className = 'stamp-card-mark';
    badge.textContent = formatStampMark(count);

    btn.appendChild(iconWrap);
    btn.appendChild(textWrap);
    btn.appendChild(badge);
    btn.addEventListener('click', () => onSelectStamp(stamp.id));
    els.stampGrid.appendChild(btn);
  }

  renderStampDetailView(els, stampBook, selectedStampId);
}

export function createGalleryCardElement(item, { onRestore, onDelete }, doc = document) {
  const card = doc.createElement('article');
  card.className = 'gallery-card';

  const loadBtn = doc.createElement('button');
  loadBtn.type = 'button';
  loadBtn.className = 'gallery-card-main';
  loadBtn.title = 'この条件で結晶を再現する';

  const thumbWrap = doc.createElement('div');
  thumbWrap.className = 'gallery-thumb-wrap';
  if (isSafeThumbnailUrl(item.thumbnail)) {
    const img = doc.createElement('img');
    img.src = item.thumbnail;
    img.alt = `${item.name}のサムネイル`;
    img.loading = 'lazy';
    thumbWrap.appendChild(img);
  }

  const meta = doc.createElement('div');
  meta.className = 'gallery-meta';
  const nameEl = doc.createElement('strong');
  nameEl.className = 'gallery-name';
  nameEl.textContent = item.name;
  const condEl = doc.createElement('span');
  condEl.className = 'gallery-cond';
  const badge = item.wasModifiedMidGrowth ? ' · 途中変化あり' : '';
  condEl.textContent = `${Number(item.temperature).toFixed(1)}℃ / ${item.humidity}%${badge}`;
  meta.appendChild(nameEl);
  meta.appendChild(condEl);

  loadBtn.appendChild(thumbWrap);
  loadBtn.appendChild(meta);
  loadBtn.addEventListener('click', () => onRestore(item));

  const delBtn = doc.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'gallery-del-btn';
  delBtn.setAttribute('aria-label', `${item.name}を図鑑から削除`);
  delBtn.textContent = '×';
  delBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    onDelete(item);
  });

  card.appendChild(loadBtn);
  card.appendChild(delBtn);
  return card;
}

export function renderGalleryView(els, items, { onRestore, onDelete }, doc = document) {
  els.galleryCount.textContent = `${items.length} / 24`;
  if (els.headerGalleryCount) {
    els.headerGalleryCount.textContent = String(items.length);
  }
  els.galleryGrid.innerHTML = '';

  const isEmpty = items.length === 0;
  els.galleryEmpty.hidden = !isEmpty;
  els.galleryGrid.hidden = isEmpty;
  if (isEmpty) return;

  for (const item of items) {
    els.galleryGrid.appendChild(createGalleryCardElement(item, { onRestore, onDelete }, doc));
  }
}
