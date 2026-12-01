const PROVIDERS = {
  gemini: {
    label: 'Google Gemini',
    keyPlaceholder: 'AIza...',
    keyUrl: 'https://aistudio.google.com/apikey',
    models: [
      { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen（推薦）' },
      { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite' }
    ]
  },
  openai: {
    label: 'OpenAI GPT',
    keyPlaceholder: 'sk-...',
    keyUrl: 'https://platform.openai.com/api-keys',
    models: [
      { id: 'gpt-5-nano', name: 'GPT-5 nano（最快回覆）' },
      { id: 'gpt-5-mini', name: 'GPT-5 mini（穩定解題）' }
    ]
  }
};

function loadSetting(name, fallback = '') {
  return localStorage.getItem(name) || sessionStorage.getItem(name) || fallback;
}
function cleanKey(value) { return String(value || '').replace(/[\s\u200B-\u200D\uFEFF]/g, ''); }
function keySummary(key) {
  const k = cleanKey(key);
  if (!k) return '目前未儲存 API Key';
  return `已儲存 Key：${k.slice(0, 6)}...${k.slice(-4)}（長度 ${k.length}）`;
}


let imgDataURLs = [], apiMessages = [], busy = false, lightboxIndex = 0, solveEpoch = 0;
// self-test compatibility markers: SolutionCore.prepare(reply, prepareOptions) / setMainSolution(prepared.text)
const detailMode = false;

function isForceStoichiometry() {
  return !!document.getElementById('stoichiometryToggle')?.checked;
}

function isCalcCompact() {
  return !!document.getElementById('calcCompactToggle')?.checked;
}

const ANSWER_GUIDED_KEY = 'solver-answer-guided';

function isAnswerGuidedEnabled() {
  return !!document.getElementById('refAnswerCheckToggle')?.checked;
}

// 舊名稱保留給既有流程呼叫點；語意已改為「答案導向詳解」。
function isRefAnswerDeepCheckEnabled() {
  return isAnswerGuidedEnabled();
}

function getQuestionNumberScope(hasImage = false, supplement = '') {
  const raw = String(document.getElementById('questionNumberInput')?.value || '');
  const numbers = [...new Set((raw.match(/\d+/g) || [])
    .map((value) => String(Number(value)))
    .filter((value) => Number(value) > 0))];
  if (numbers.length) {
    return {
      numbers,
      directive: `\n\n【指定題號】只解第 ${numbers.join('、')} 題。`
    };
  }
  const requested = typeof window.parseRequestedSolveScope === 'function'
    ? window.parseRequestedSolveScope(supplement) : { mode: 'default' };
  if (requested.mode !== 'default') {
    const directive = typeof window.requestedScopeDirective === 'function'
      ? window.requestedScopeDirective(requested) : '';
    return { numbers: requested.numbers || [], directive: directive ? `\n\n${directive}` : '' };
  }
  return {
    numbers: [],
    directive: hasImage
      ? '\n\n【預設範圍】未指定題號或題數；只解圖片中由上至下第一個完整題目，不延伸解其他題目。'
      : ''
  };
}

function initAnswerGuidedToggle() {
  const el = document.getElementById('refAnswerCheckToggle');
  if (!el) return;
  // 新模式的語意比舊「加強核對」更強，不沿用舊儲存值，避免無意間啟用確認答案模式。
  const saved = loadSetting(ANSWER_GUIDED_KEY, '0');
  el.checked = saved === '1' || saved === 'true';
  el.addEventListener('change', () => {
    const value = el.checked ? '1' : '0';
    localStorage.setItem(ANSWER_GUIDED_KEY, value);
    sessionStorage.setItem(ANSWER_GUIDED_KEY, value);
  });
}

function logInjectedSolveSpec(formatRoute, advancedBlock) {
  const promptText = String(advancedBlock || '').trim();
  if (!promptText) return;
  const chapters = formatRoute?.solveSpec?.chapters
    ?.filter((item) => item?.applicability !== 'not-applicable')
    ?.map((item) => ({
      chapter: item.label,
      mode: item.applicability === 'forced' ? 'forced' : item.applicability,
      topics: item.topics?.filter((topic) => topic.applicability === 'applicable').map((topic) => topic.label) || []
    })) || [];
  console.info('章節提醒已加入', {
    enabled: true,
    route: formatRoute?.id || 'plain',
    chapters,
    promptPreview: promptText.slice(0, 500)
  });
}

function buildSolveResponseSchema() {
  return JSON.parse(JSON.stringify(window.SolutionCore.SCHEMA));
}

function hasExplicitChoiceOptions(questionText) {
  const text = String(questionText || '');
  // 不假定選項一定是 A–E：可辨識括號標籤、中文序號、數字、英文字母或羅馬數字。
  const label = String.raw`(?:[A-Za-z]|[甲乙丙丁戊己庚辛壬癸]|[一二三四五六七八九十]|[IVXLCDM]+|\d{1,2})`;
  const labels = text.match(new RegExp(String.raw`[（(]\s*${label}\s*[）)]|(?:^|[\r\n])\s*${label}\s*[.、．)]`, 'g')) || [];
  return labels.length >= 2;
}

function normalizeNumericExpression(value) {
  let text = String(value || '')
    .replace(/[−–—]/g, '-')
    .replace(/\\(?:times|cdot)/g, '*')
    .replace(/\\div/g, '/')
    .replace(/[×·]/g, '*')
    .replace(/÷/g, '/')
    .replace(/\\(?:left|right)/g, '')
    .replace(/10\s*\^\s*\{\s*([+\-]?\d+)\s*\}/g, '10^($1)');
  for (let pass = 0; pass < 4; pass += 1) {
    const next = text.replace(/\\(?:d?frac|tfrac)\{([^{}]+)\}\{([^{}]+)\}/g, '(($1)/($2))');
    if (next === text) break;
    text = next;
  }
  text = text
    .replace(/\\mathrm\{(?:mol|mL|L|M|g|mg|kg|s|min|h|atm|kPa|Pa)\}/gi, '')
    .replace(/(?:mol|mL|L|M|g|mg|kg|s|min|h|atm|kPa|Pa)\b/gi, '')
    .replace(/,/g, '')
    .replace(/\s+/g, '');
  return text;
}

function evaluateNumericExpression(value) {
  const expression = normalizeNumericExpression(value);
  if (!/\d/.test(expression) || !/^[0-9eE+\-*/().^]+$/.test(expression)) return null;
  try {
    const result = typeof math !== 'undefined' && typeof math.evaluate === 'function'
      ? Number(math.evaluate(expression))
      : NaN;
    return Number.isFinite(result) ? result : null;
  } catch (_) {
    return null;
  }
}

function auditCalculationDocument(documentValue) {
  const issues = [];
  let checked = 0;
  const blocks = Array.isArray(documentValue?.blocks) ? documentValue.blocks : [];
  blocks.forEach((block, blockIndex) => {
    if (!['calculation', 'paragraph', 'choice'].includes(block?.type)) return;
    const source = String(block.text || block.expression || '');
    // 選擇題／段落常含多條獨立算式；先拆句再驗，避免把 0.001≠0.003 誤判成同一條等號鏈。
    const clauses = source
      .split(/[。；;！？\n]+/)
      .flatMap((clause) => {
        if ((clause.match(/[=＝≈]/g) || []).length <= 1) return [clause];
        return clause.split(/[，,]/);
      })
      .map((clause) => String(clause || '').trim())
      .filter((clause) => (clause.match(/[=＝≈]/g) || []).length >= 1);
    clauses.forEach((clause) => {
      const numericValues = clause.split(/[=＝≈]/).map((segment) => {
        if (/[\u4e00-\u9fff]/.test(segment)) return null;
        return evaluateNumericExpression(segment);
      }).filter((value) => value !== null);
      for (let index = 1; index < numericValues.length; index += 1) {
        const left = numericValues[index - 1];
        const right = numericValues[index];
        checked += 1;
        const scale = Math.max(Math.abs(left), Math.abs(right), 1e-12);
        if (Math.abs(left - right) > Math.max(1e-10, scale * 0.015)) {
          issues.push(`第 ${blockIndex + 1} 個區塊的等號兩側不一致（${left} ≠ ${right}）`);
        }
      }
    });
  });
  return { checked, issues };
}

function buildNotationRepairSchema() {
  return {
    type: 'object', additionalProperties: false, required: ['patches'],
    properties: {
      patches: {
        type: 'array', maxItems: 8,
        items: {
          type: 'object', additionalProperties: false, required: ['blockIndex', 'field', 'text'],
          properties: {
            blockIndex: { type: 'integer', minimum: 0 },
            field: { type: 'string', enum: ['text', 'expression'] },
            text: { type: 'string' }
          }
        }
      }
    }
  };
}

const NOTATION_REPAIR_SYSTEM = '只修正詳解中的化學式、電荷與上下標記號；不得改變數字、運算、等號關係、物理結論或區塊順序。物種與選項標記只能取自原題證據。只回傳指定 JSON。';

function parseNotationRepair(raw) {
  const source = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  try {
    const parsed = JSON.parse(source.slice(source.indexOf('{')));
    return parsed && Array.isArray(parsed.patches) ? parsed : null;
  } catch (_) {
    return null;
  }
}

async function repairNotationIfNeeded(cfg, prepared, evidence, prepareOptions) {
  const audit = prepared?.notationAudit;
  if (!audit?.repairable || !Array.isArray(audit.issues) || !audit.issues.length) {
    return { prepared, attempted: false, accepted: false };
  }
  const targets = audit.issues
    .filter((issue) => issue.repairable)
    .map((issue) => ({ blockIndex: issue.blockIndex, field: issue.field, code: issue.code, value: issue.value }));
  const blocks = targets.map((target) => ({
    blockIndex: target.blockIndex,
    field: target.field,
    type: prepared.document.blocks[target.blockIndex]?.type,
    value: prepared.document.blocks[target.blockIndex]?.[target.field] || ''
  }));
  const request = JSON.stringify({
    evidence: String(evidence || '').slice(0, 8000),
    issues: targets,
    blocks
  });
  try {
    const response = await callAPI(cfg, [{ role: 'user', content: request }], NOTATION_REPAIR_SYSTEM, {
      temperature: 0,
      maxOutputTokens: 1024,
      timeoutMs: 45000,
      maxContinue: 0,
      tokenStage: 'notation_repair',
      responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: buildNotationRepairSchema() } }
    });
    const parsed = parseNotationRepair(response.text);
    const applied = parsed
      ? window.SolutionCore.applyNotationPatches(prepared.document, parsed.patches, prepareOptions)
      : { ok: false, reason: 'invalid_repair_json' };
    if (!applied.ok) {
      return {
        prepared: { ...prepared, notationAudit: { ...audit, repairAttempted: true, repairAccepted: false, repairReason: applied.reason } },
        attempted: true, accepted: false
      };
    }
    const repaired = window.SolutionCore.prepare(applied.document, prepareOptions);
    return {
      prepared: {
        ...repaired,
        notationAudit: {
          ...repaired.notationAudit,
          issues: audit.issues,
          repairAttempted: true,
          repairAccepted: true
        }
      },
      attempted: true, accepted: true
    };
  } catch (error) {
    console.warn('上下標局部修復失敗，保留原詳解', error);
    return {
      prepared: { ...prepared, notationAudit: { ...audit, repairAttempted: true, repairAccepted: false, repairReason: 'request_failed' } },
      attempted: true, accepted: false
    };
  }
}

function buildAnswerGuidedReviewSchema() {
  const schema = JSON.parse(JSON.stringify(window.SolutionCore.SCHEMA));
  schema.required = ['reviewStatus', 'reviewNote', 'blocks', 'answer'];
  schema.properties.reviewStatus = { type: 'string', enum: ['supported', 'conflict'] };
  schema.properties.reviewNote = { type: 'string' };
  return schema;
}

const ANSWER_GUIDED_REVIEW_SYSTEM = '你是答案導向詳解的最後審核器。已確認答案是正確目標；檢查草稿是否以原題證據與正確概念支持每個判斷，並直接回傳修正後的完整詳解。不得把答案本身當作理由，不得編造題目沒有的條件、數據或現象；若有選項，先建立正確選項的概念基準，再依原題順序簡潔分析全部選項，不重述選項原文。若題目證據不足或與答案衝突，reviewStatus=conflict，reviewNote 說明具體原因，詳解中也要標明限制。所有公式使用 AsciiMath；只回傳指定 JSON。';

function parseAnswerGuidedReview(raw) {
  try {
    const parsed = window.SolutionCore.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (!['supported', 'conflict'].includes(parsed.reviewStatus)) return null;
    if (!Array.isArray(parsed.blocks) || typeof parsed.answer !== 'string') return null;
    return {
      reviewStatus: parsed.reviewStatus,
      reviewNote: String(parsed.reviewNote || '').trim(),
      blocks: parsed.blocks,
      answer: parsed.answer
    };
  } catch (_) {
    return null;
  }
}

function validateAnswerGuidedReview(parsed, originalPrepared, refAnswer, prepareOptions) {
  if (!parsed) return { ok: false, reason: 'invalid_review_json' };
  if (parsed.reviewStatus === 'conflict' && !parsed.reviewNote) {
    return { ok: false, reason: 'conflict_without_note' };
  }
  const prepared = window.SolutionCore.prepare({ blocks: parsed.blocks, answer: parsed.answer }, prepareOptions);
  if (!prepared.ok || !prepared.document) return { ok: false, reason: 'invalid_review_document' };
  const structureIssues = typeof window.SolutionCore.auditRequiredSections === 'function'
    ? window.SolutionCore.auditRequiredSections(prepared.document) : [];
  if (structureIssues.length) return { ok: false, reason: `review_structure:${structureIssues.join('；')}` };
  const originalChoices = (originalPrepared?.document?.blocks || []).filter((block) => block?.type === 'choice').length;
  const reviewedChoices = (prepared.document.blocks || []).filter((block) => block?.type === 'choice').length;
  if (originalChoices > 0 && reviewedChoices < originalChoices) {
    return { ok: false, reason: 'review_removed_choice_analysis' };
  }
  const answerMatches = typeof window.SolutionCore.answersMatch === 'function'
    ? window.SolutionCore.answersMatch(prepared.document.answer, refAnswer) : false;
  if (!answerMatches) return { ok: false, reason: 'review_answer_mismatch' };
  let finalPrepared = prepared;
  if (parsed.reviewStatus === 'conflict' && parsed.reviewNote && !prepared.text.includes(parsed.reviewNote)) {
    const blocks = prepared.document.blocks.map((block) => ({ ...block }));
    const headingIndex = blocks.findIndex((block) => block?.type === 'heading' && String(block.text || '').trim() === '依據與推導');
    const insertAt = headingIndex >= 0 ? headingIndex + 1 : blocks.length;
    blocks.splice(insertAt, 0, { type: 'paragraph', text: `審核提醒：${parsed.reviewNote}` });
    finalPrepared = window.SolutionCore.prepare({ blocks, answer: prepared.document.answer }, prepareOptions);
    if (!finalPrepared.ok) return { ok: false, reason: 'conflict_note_injection_failed' };
  }
  return {
    ok: true,
    prepared: finalPrepared,
    status: parsed.reviewStatus,
    note: parsed.reviewNote
  };
}

async function reviewAnswerGuidedSolution(cfg, prepared, context = {}) {
  const images = Array.isArray(context.images) ? context.images.filter((item) => item?.dataUrl) : [];
  const request = JSON.stringify({
    originalQuestion: String(context.questionBody || ''),
    confirmedAnswer: String(context.refAnswer || ''),
    questionAnalysis: String(context.questionAnalysis?.memo || ''),
    auditCard: String(context.localAuditCardBlock || ''),
    draftDocument: prepared?.document || null
  });
  const content = images.length
    ? [
      ...images.map((item) => ({ type: 'image_url', image_url: { url: item.dataUrl, detail: 'high' } })),
      { type: 'text', text: request }
    ]
    : request;
  try {
    const response = await callAPI(cfg, [{ role: 'user', content }], ANSWER_GUIDED_REVIEW_SYSTEM, {
      temperature: 0.1,
      maxOutputTokens: 4096,
      timeoutMs: 120000,
      maxContinue: 0,
      tokenStage: 'answer_review',
      responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: buildAnswerGuidedReviewSchema() } }
    });
    const parsed = parseAnswerGuidedReview(response.text);
    const checked = validateAnswerGuidedReview(parsed, prepared, context.refAnswer, context.prepareOptions);
    if (!checked.ok) {
      return { attempted: true, accepted: false, status: 'failed', note: checked.reason };
    }
    return {
      attempted: true,
      accepted: true,
      status: checked.status,
      note: checked.note,
      prepared: checked.prepared
    };
  } catch (error) {
    console.warn('答案導向詳解審核失敗，保留未驗證草稿', error);
    return { attempted: true, accepted: false, status: 'failed', note: 'request_failed' };
  }
}

window.auditCalculationDocument = auditCalculationDocument;

function getSolveSpec() {
  return typeof window.SolveSpec !== 'undefined' && window.SolveSpec.fromInputs
    ? window.SolveSpec.fromInputs(document)
    : { version: 1, enabled: false, typeIds: [], types: [] };
}

function renderChapterOptions() {
  const host = document.getElementById('chapterOptions');
  if (!host || typeof window.SolveSpec === 'undefined') return;
  const groupInfo = {
    '結構與鍵結': '從原子、電子到分子結構與作用力。',
    '物質與反應': '反應式、能量、氣體與溶液的定量判讀。',
    '反應與平衡': '速率、平衡、酸鹼與電化學的條件推論。',
    '元素與應用': '元素、有機、材料與大分子的結構－性質連結。',
    '實驗與資料': '實驗設計、量測品質與資料證據。'
  };
  const groups = Object.entries(window.SolveSpec.CHAPTERS).reduce((all, [id, chapter]) => {
    (all[chapter.group] ||= []).push([id, chapter]);
    return all;
  }, {});
  host.innerHTML = Object.entries(groups).map(([group, chapters]) => `
    <section class="chapter-option-group" aria-labelledby="chapter-group-${group}">
      <div class="chapter-option-group-head"><h3 id="chapter-group-${group}">${group}</h3><p>${groupInfo[group] || ''}</p></div>
      <div class="solve-spec-row">${chapters.map(([id, chapter]) => {
        const topicCount = chapter.topics?.length || 0;
        return `<label class="option-toggle" for="chapter-${id}"><input type="checkbox" id="chapter-${id}" data-chapter-id="${id}"><span class="option-toggle-ui" aria-hidden="true"></span><span class="option-toggle-copy"><span class="option-toggle-label">${chapter.label}</span><span class="option-toggle-description">${chapter.description}</span><span class="option-toggle-meta">${topicCount} 個細項會依題目自動套用</span></span></label>`;
      }).join('')}</div>
    </section>`).join('');
}

function updateSolveSpecStatus() {
  const status = document.getElementById('solveSpecStatus');
  if (!status) return;
  const baseSpec = getSolveSpec();
  const question = document.getElementById('textQuestionInput')?.value || '';
  const route = typeof window.SolveSpec !== 'undefined' && window.SolveSpec.route
    ? window.SolveSpec.route(baseSpec, question, { forceStoichiometry: isForceStoichiometry(), forceCalcCompact: isCalcCompact() })
    : { id: 'plain', origin: 'auto', solveSpec: baseSpec };
  const chapterStatus = typeof window.SolveSpec !== 'undefined' && window.SolveSpec.describeRoute
    ? window.SolveSpec.describeRoute(route)
    : '未啟用題型規格，將依題目自動判斷。';
  status.textContent = chapterStatus;
  status.classList.toggle('is-active', route.id !== 'plain');
}

function resetSolveSpec() {
  document.querySelectorAll('input[data-solve-type], input[data-chapter-id]').forEach((input) => { input.checked = false; });
  updateSolveSpecStatus();
}

function resetStoichiometryToggle() {
  const el = document.getElementById('stoichiometryToggle');
  if (el) el.checked = false;
}

function resetCalcCompactToggle() {
  const el = document.getElementById('calcCompactToggle');
  if (el) el.checked = false;
}

function initSolveOptionToggles() {
  resetStoichiometryToggle();
  resetCalcCompactToggle();
  resetSolveSpec();
  initAnswerGuidedToggle();
}

function initStoichiometryToggle() {
  initSolveOptionToggles();
}
const MAX_IMAGES = 2;
function providerModelIds(provider) {
  return new Set((PROVIDERS[provider]?.models || []).map(m => m.id));
}
function defaultModelFor(provider) {
  return PROVIDERS[provider]?.models?.[0]?.id || '';
}
function providerKeyName(provider) { return `aik:${provider}`; }
function providerModelName(provider) { return `aim:${provider}`; }
function loadProviderKey(provider) {
  return cleanKey(loadSetting(providerKeyName(provider), provider === loadSetting('aip', 'gemini') ? loadSetting('aik', '') : ''));
}
function loadProviderModel(provider) {
  const saved = loadSetting(providerModelName(provider), provider === loadSetting('aip', 'gemini') ? loadSetting('aim', '') : '');
  return providerModelIds(provider).has(saved) ? saved : defaultModelFor(provider);
}
const savedProvider = PROVIDERS[loadSetting('aip', 'gemini')] ? loadSetting('aip', 'gemini') : 'gemini';
const cfg = {
  provider: savedProvider,
  key: loadProviderKey(savedProvider),
  model: loadProviderModel(savedProvider)
};

function onProviderChange() {
  const provider = document.getElementById('providerSel').value;
  const p = PROVIDERS[provider];
  const sel = document.getElementById('modelSel');
  sel.innerHTML = p.models.map(m => `<option value="${m.id}">${m.name}</option>`).join('');
  sel.value = provider === cfg.provider ? cfg.model : loadProviderModel(provider);
  document.getElementById('keyInput').placeholder = p.keyPlaceholder;
  document.getElementById('keyHelp').href = p.keyUrl;
  document.getElementById('keyLink').href = p.keyUrl;
  if (document.getElementById('overlay').classList.contains('show')) {
    const key = provider === cfg.provider ? cfg.key : loadProviderKey(provider);
    document.getElementById('keyInput').value = key;
    document.getElementById('keyStatus').textContent = keySummary(key);
  }
}

function openModal() {
  document.getElementById('providerSel').value = cfg.provider;
  onProviderChange();
  document.getElementById('modelSel').value = cfg.model;
  document.getElementById('keyInput').value = cfg.key;
  document.getElementById('keyStatus').textContent = keySummary(cfg.key);
  document.getElementById('overlay').classList.add('show');
}
function closeModal() { document.getElementById('overlay').classList.remove('show'); }
function overlayClick(e) { if (e.target.id === 'overlay') closeModal(); }
function saveSettings() {
  cfg.provider = document.getElementById('providerSel').value;
  cfg.key = cleanKey(document.getElementById('keyInput').value);
  cfg.model = document.getElementById('modelSel').value;
  localStorage.setItem('aip', cfg.provider);
  localStorage.setItem(providerKeyName(cfg.provider), cfg.key);
  localStorage.setItem(providerModelName(cfg.provider), cfg.model);
  localStorage.setItem('aik', cfg.key);
  localStorage.setItem('aim', cfg.model);
  sessionStorage.setItem('aip', cfg.provider);
  sessionStorage.setItem(providerKeyName(cfg.provider), cfg.key);
  sessionStorage.setItem(providerModelName(cfg.provider), cfg.model);
  sessionStorage.setItem('aik', cfg.key);
  sessionStorage.setItem('aim', cfg.model);
  document.getElementById('keyInput').value = cfg.key;
  document.getElementById('keyStatus').textContent = keySummary(cfg.key);
  closeModal();
  toast(`設定已儲存：${keySummary(cfg.key)}`);
}

function openLightbox(index = 0) {
  const img = imgDataURLs[index];
  if (!img) return;
  lightboxIndex = index;
  const lb = document.getElementById('imgLightbox');
  document.getElementById('lightboxImg').src = img.dataUrl;
  lb.hidden = false;
  document.body.classList.add('is-lightbox-open');
}

function downloadImage(index = 0) {
  const item = imgDataURLs[index];
  if (!item?.dataUrl) return;
  const a = document.createElement('a');
  a.href = item.dataUrl;
  a.download = item.name || `題目圖片-${index + 1}.jpg`;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function downloadLightboxImage(e) {
  e?.stopPropagation();
  downloadImage(lightboxIndex);
}
function closeLightbox(e) {
  if (e && e.target !== e.currentTarget && !e.target.classList.contains('lightbox-img')) return;
  document.getElementById('imgLightbox').hidden = true;
  document.body.classList.remove('is-lightbox-open');
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeLightbox();
});

const zone = document.getElementById('zone');
zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('over'); });
zone.addEventListener('dragleave', () => zone.classList.remove('over'));
zone.addEventListener('drop', e => {
  e.preventDefault(); zone.classList.remove('over');
  const files = [...e.dataTransfer.files].filter(f => f.type.startsWith('image/'));
  if (files.length) onFilesSelected(files);
});
document.addEventListener('paste', e => {
  const item = [...e.clipboardData.items].find(i => i.type.startsWith('image/'));
  if (item) onFilesSelected([item.getAsFile()]);
});

function getSolveModeTag() {
  const modelMeta = PROVIDERS[cfg.provider]?.models?.find(m => m.id === cfg.model);
  const modelLabel = modelMeta?.name?.split('（')[0]?.trim() || cfg.model;
  return modelLabel;
}

function appendSolveModeTag(text) {
  const base = String(text || '').trim();
  const tag = getSolveModeTag();
  if (!base) return tag;
  if (base.includes(tag)) return base;
  return `${base}｜${tag}`;
}

function hasSolveInput() {
  const textQ = document.getElementById('textQuestionInput')?.value.trim() || '';
  return !!(textQ || (imgDataURLs.length && imgDataURLs.every(item => item.dataUrl)));
}

function updateSolveButtonState() {
  const btn = document.getElementById('solveBtn');
  const imageLoading = imgDataURLs.some(item => !item.dataUrl);
  if (btn) btn.disabled = busy || imageLoading || !hasSolveInput();
}

function refreshPreviewUI() {
  const slots = [
    { wrap: 'prevWrap', img: 'prevImg', name: 'prevName', remove: 'previewRemove0', download: 'previewDownload0' },
    { wrap: 'prevWrap2', img: 'prevImg2', name: 'prevName2', remove: 'previewRemove1', download: 'previewDownload1' }
  ];
  slots.forEach((slot, i) => {
    const item = imgDataURLs[i];
    const wrap = document.getElementById(slot.wrap);
    if (!wrap) return;
    const removeBtn = document.getElementById(slot.remove);
    const downloadBtn = document.getElementById(slot.download);
    if (item) {
      document.getElementById(slot.img).src = item.dataUrl;
      document.getElementById(slot.name).textContent = item.name || `圖片 ${i + 1}`;
      wrap.classList.add('show');
      if (removeBtn) {
        removeBtn.hidden = false;
        removeBtn.disabled = busy;
      }
      if (downloadBtn) {
        downloadBtn.hidden = false;
        downloadBtn.disabled = busy || !item.dataUrl;
      }
    } else {
      document.getElementById(slot.img).src = '';
      document.getElementById(slot.name).textContent = '';
      wrap.classList.remove('show');
      if (removeBtn) removeBtn.hidden = true;
      if (downloadBtn) downloadBtn.hidden = true;
    }
  });
}

function removeImage(index) {
  if (busy) return;
  const i = Number(index);
  if (i < 0 || i >= imgDataURLs.length) return;
  imgDataURLs.splice(i, 1);
  apiMessages = [];
  refreshPreviewUI();
  clearThreads();
  document.getElementById('chatInputWrap')?.classList.remove('show');
  document.getElementById('resultCard')?.classList.remove('show');
  setBadge('就緒');
  updateSolveButtonState();
}

function onFilesSelected(fileList) {
  const files = [...(fileList || [])].filter(f => f?.type?.startsWith('image/'));
  if (!files.length) return;
  let added = 0;
  for (const file of files) {
    if (imgDataURLs.length >= MAX_IMAGES) {
      if (!added) toast(`最多上傳 ${MAX_IMAGES} 張圖片`);
      break;
    }
    addImage(file);
    added++;
  }
  document.getElementById('fileInput').value = '';
}

function addImage(file) {
  if (!file || imgDataURLs.length >= MAX_IMAGES) {
    if (imgDataURLs.length >= MAX_IMAGES) toast(`最多上傳 ${MAX_IMAGES} 張圖片`);
    return;
  }
  const item = { dataUrl: '', name: file.name || '題目圖片', loading: true };
  imgDataURLs.push(item);
  refreshPreviewUI();
  updateSolveButtonState();
  prepareImageForApi(file).then(dataUrl => {
    if (!imgDataURLs.includes(item)) return;
    item.dataUrl = dataUrl;
    item.loading = false;
    apiMessages = [];
    clearThreads();
    document.getElementById('chatInputWrap').classList.remove('show');
    refreshPreviewUI();
    updateSolveButtonState();
  }).catch(error => {
    if (!imgDataURLs.includes(item)) return;
    imgDataURLs = imgDataURLs.filter(candidate => candidate !== item);
    refreshPreviewUI();
    updateSolveButtonState();
    toast(`圖片讀取失敗：${error?.message || '請重新選取圖片'}`);
  });
}

async function prepareImageForApi(file) {
  const maxDimension = 2200;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (_) {
    bitmap = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('瀏覽器無法讀取此圖片格式'));
      reader.onload = () => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('圖片格式不支援或檔案已損壞'));
        image.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }
  const width = bitmap.width || bitmap.naturalWidth;
  const height = bitmap.height || bitmap.naturalHeight;
  if (!width || !height) throw new Error('圖片尺寸無法辨識');
  const scale = Math.min(1, maxDimension / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('無法處理圖片');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.84));
  if (!blob) throw new Error('圖片壓縮失敗');
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('壓縮後圖片讀取失敗'));
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  });
}

function clearAll() {
  solveEpoch += 1;
  imgDataURLs = []; apiMessages = [];
  document.getElementById('fileInput').value = '';
  document.getElementById('textQuestionInput').value = '';
  document.getElementById('answerInput').value = '';
  document.getElementById('questionNumberInput').value = '';
  document.getElementById('chatInput').value = '';
  window.__lastRawReply = '';
  window.__lastCompiledReply = '';
  lightboxIndex = 0;
  resetStoichiometryToggle();
  resetCalcCompactToggle();
  resetSolveSpec();
  refreshPreviewUI();
  document.getElementById('resultCard').classList.remove('show');
  clearSolveValidation();
  clearThreads();
  document.getElementById('chatInputWrap').classList.remove('show');
  setBadge('就緒');
  setBusy(false);
  updateSolveButtonState();
}

function esc(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg; el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2200);
}
function setBadge(txt, bg, color) {
  const b = document.getElementById('badge');
  b.textContent = txt;
  if (bg && color) {
    b.style.background = bg;
    b.style.color = color;
  } else {
    b.style.background = '';
    b.style.color = '';
  }
}
function setBusy(on) {
  busy = on;
  document.getElementById('loading').classList.toggle('show', on);
  document.getElementById('sendBtn').disabled = on;
  updateSolveButtonState();
  refreshPreviewUI();
}

function clearThreads() {
  document.getElementById('mainSolution').innerHTML = '';
  document.getElementById('followupThread').innerHTML = '';
  document.getElementById('followupArea').hidden = true;
}

function scrollBoard(el) {
  if (!el) return;
  requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; });
}

function clearSolveValidation() {
  const el = document.getElementById('solveValidation');
  if (!el) return;
  el.hidden = true;
  el.textContent = '';
  el.classList.remove('is-warning');
}

function clearQuestionAnalysisDebug() {
  const panel = document.getElementById('questionAnalysisDebug');
  if (!panel) return;
  panel.hidden = true;
  const memo = document.getElementById('questionAnalysisMemo');
  const raw = document.getElementById('questionAnalysisRaw');
  if (memo) memo.textContent = '';
  if (raw) raw.textContent = '';
}

function renderQuestionAnalysisDebug(questionAnalysis, rawText, localAuditCardBlock = '') {
  const panel = document.getElementById('questionAnalysisDebug');
  if (!panel) return;
  const memo = document.getElementById('questionAnalysisMemo');
  const raw = document.getElementById('questionAnalysisRaw');
  const memoText = [String(questionAnalysis?.memo || '(沒有 memo)'), String(localAuditCardBlock || '').trim()]
    .filter(Boolean)
    .join('\n\n');
  if (memo) memo.textContent = memoText;
  if (raw) raw.textContent = String(rawText || '(沒有 raw JSON)');
  panel.hidden = false;
}

function formatTokenAuditLine() {
  const audit = window.__tokenAudit?.getSession?.() || window.__tokenAudit?.getLast?.();
  const entries = Array.isArray(audit?.entries) ? audit.entries : [];
  if (!entries.length) return '';
  const stageLabels = {
    question_analysis: '審題',
    main_solve: '主解題',
    answer_review: '答案審核',
    followup: '追問'
  };
  const items = entries.map((entry) => {
    const label = stageLabels[entry.stage] || entry.stage || 'API';
    const input = Number(entry.promptTokens) || 0;
    const output = Number(entry.completionTokens) || 0;
    const total = Number(entry.totalTokens) || input + output;
    return `${label} ${input}/${output}/${total}`;
  });
  return `Token（輸入/輸出/合計）：${items.join('；')}`;
}

function getCalcCompactValidation(reply) {
  if (!isCalcCompact()) return null;
  const mathLines = String(reply || '').split(/\n+/).filter((line) => /(?:=|＝)/.test(line) && /(?:\$|\d)/.test(line));
  if (mathLines.length < 2) return { ok: null, note: '未偵測到可比對的多步計算' };
  let longestRun = 0;
  let run = 0;
  mathLines.forEach((line) => {
    if (/^[\s$\\\dA-Za-z_{}().+\-*/=＝^,，]+$/.test(line.trim())) run += 1;
    else run = 0;
    longestRun = Math.max(longestRun, run);
  });
  return longestRun > 3
    ? { ok: false, note: '偵測到連續過多拆分算式，請複核是否符合精簡設定' }
    : { ok: true, note: '本機檢查未發現過度拆分算式' };
}

function renderSolveValidation(reply, solveOpts, refAnswer) {
  const el = document.getElementById('solveValidation');
  if (!el) return;
  const lines = [];
  let warning = false;
  const questionCtx = String(solveOpts?.scopeInput || solveOpts?.questionBody || '');
  const autoFallback = solveOpts?.formatRoute?.origin === 'auto'
    && /題目資訊不足|資料不足|圖片.*(?:不清|模糊)|無法辨識/.test(String(reply || ''));
  if (solveOpts?.formatRoute && typeof window.SolveSpec?.describeRoute === 'function') {
    lines.push('格式：' + window.SolveSpec.describeRoute(solveOpts.formatRoute));
  }
  if (solveOpts?.forceStoichiometry && !autoFallback && typeof window.checkStoichiometryTableRequired === 'function') {
    const issues = window.checkStoichiometryTableRequired(reply, '', questionCtx);
    const ok = !issues.length;
    lines.push(ok ? '反應方程式：符合本機檢查' : '反應方程式：待補 ' + issues.slice(0, 2).join('；'));
    warning = warning || !ok;
  }
  const calc = getCalcCompactValidation(reply);
  if (calc) {
    lines.push('計算精簡：' + calc.note);
    warning = warning || calc.ok === false;
  }
  if (solveOpts?.structureIssues?.length) {
    lines.push('詳解結構：待補 ' + solveOpts.structureIssues.join('；'));
    warning = true;
  }
  if (solveOpts?.answerGuided) {
    const review = solveOpts.answerGuidedReview;
    if (review?.status === 'supported' && review.accepted) {
      lines.push('答案導向審核：已通過');
    } else if (review?.status === 'conflict' && review.accepted) {
      lines.push(`答案導向審核：題目證據不足${review.note ? `｜${review.note}` : ''}`);
      warning = true;
    } else {
      lines.push('答案導向審核：未完成，顯示未驗證草稿');
      warning = true;
    }
  }
  if (refAnswer && typeof window.answersMatch === 'function') {
    const ok = window.answersMatch(reply, refAnswer);
    lines.push(solveOpts?.answerGuided
      ? (ok ? '指定答案：一致' : '指定答案：未對齊')
      : (ok ? '對齊參考答案：已成功' : '對齊參考答案：未能在題目條件下對齊'));
    warning = warning || !ok;
  }
  if (solveOpts?.calculationAudit?.issues?.length) {
    lines.push('本機算式提醒：' + solveOpts.calculationAudit.issues.slice(0, 2).join('；')
      + '（不擋顯示；可填指定答案再解一次）');
    warning = true;
  } else if (solveOpts?.calculationAudit?.checked) {
    lines.push(`本機算式驗算：${solveOpts.calculationAudit.checked} 組等號一致`);
  }
  if (solveOpts?.notationAudit?.issues?.length) {
    const status = solveOpts.notationAudit.repairAccepted ? '已局部修復' : '保留原文，待人工確認';
    lines.push(`符號稽核：${status}`);
    warning = true;
  }
  const tokenLine = formatTokenAuditLine();
  if (tokenLine) lines.unshift(tokenLine);
  if (!lines.length) return clearSolveValidation();
  el.hidden = false;
  el.textContent = '設定驗證｜' + lines.join('｜');
  el.classList.toggle('is-warning', warning);
}

async function renderAiInto(container, text, options = {}) {
  const previousVisibility = container?.style?.visibility || '';
  if (container?.style) container.style.visibility = 'hidden';
  try {
    if (!window.AsciiSolutionRender?.renderInto) {
      throw new Error('AsciiMath 詳解 renderer 未載入，請強制重新整理頁面');
    }
    let body = text || '';
    if (typeof body === 'string' && typeof MolResolver !== 'undefined' && MolResolver.preprocessSmilesToMol) {
      body = MolResolver.preprocessSmilesToMol(body);
    }
    if (typeof body === 'string' && typeof SmilesDraw !== 'undefined' && SmilesDraw.preprocess) {
      body = SmilesDraw.preprocess(body);
    }
    window.__LAST_RENDER_PIPELINE = 'asciimath';
    await window.AsciiSolutionRender.renderInto(container, body);
    if (container?.style) container.style.visibility = previousVisibility;
    const drawTasks = [];
    if (typeof MolfileDraw !== 'undefined' && MolfileDraw.scan) {
      drawTasks.push(MolfileDraw.scan(container));
    }
    if (typeof SmilesDraw !== 'undefined' && SmilesDraw.scan) {
      drawTasks.push(SmilesDraw.scan(container));
    }
    const afterDraw = () => {
      if (typeof StructureLayout !== 'undefined' && StructureLayout.apply) {
        StructureLayout.apply(container);
      }
    };
    if (drawTasks.length) {
      Promise.all(drawTasks).then(afterDraw).catch((err) => {
        console.warn('結構圖繪製', err);
        afterDraw();
      });
    } else {
      afterDraw();
    }
  } catch (err) {
    if (container?.style) container.style.visibility = previousVisibility;
    console.error('詳解渲染失敗', err);
    container.innerHTML = `<article class="markdown-body chem-markdown"><p class="solution-render-error">詳解渲染失敗：${esc(String(err.message || err))}。請 Ctrl+F5 重新整理後再試。</p></article>`;
  }
}

async function setMainSolution(text, options = {}) {
  const el = document.getElementById('mainSolution');
  await renderAiInto(el, text, options);
  scrollBoard(el);
}

function appendFollowupUser(text) {
  document.getElementById('followupArea').hidden = false;
  const block = document.createElement('div');
  block.className = 'followup-block';
  block.innerHTML = `<div class="followup-user"><span class="followup-tag">追問</span>${esc(text)}</div><div class="followup-reply board-reply followup-pending">撰寫中…</div>`;
  document.getElementById('followupThread').appendChild(block);
  block.scrollIntoView({ behavior: 'smooth', block: 'end' });
  return block;
}

async function fillFollowupReply(block, text) {
  const reply = block.querySelector('.followup-reply');
  reply.classList.remove('followup-pending');
  await renderAiInto(reply, text);
  block.scrollIntoView({ behavior: 'smooth', block: 'end' });
}

function submitFollowUp(e) {
  if (e) e.preventDefault();
  sendFollowUp();
  return false;
}

function chatKeydown(e) {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendFollowUp(); }
}

async function startSolve() {
  if (busy || !hasSolveInput()) return;
  if (imgDataURLs.some(item => !item.dataUrl)) {
    toast('圖片仍在處理，請稍候再開始解題');
    return;
  }
  const activeSolveEpoch = ++solveEpoch;

  const textQuestion = document.getElementById('textQuestionInput').value.trim();
  const refAnswer = document.getElementById('answerInput').value.trim();
  const answerGuided = !!refAnswer && isAnswerGuidedEnabled();
  const hasImage = imgDataURLs.length > 0;
  const questionNumberScope = getQuestionNumberScope(hasImage, textQuestion);
  const molPreview = typeof MolfileDraw !== 'undefined' && MolfileDraw.parseRequest
    ? MolfileDraw.parseRequest(textQuestion)
    : null;

  if (molPreview && !hasImage) {
    document.getElementById('resultCard').classList.add('show');
    document.getElementById('chatInputWrap').classList.remove('show');
    clearThreads();
    setBusy(true);
    setBadge('預存結構…', '#F9F3E6', '#8A6D3B');
    try {
      const el = document.getElementById('mainSolution');
      el.innerHTML = '';
      const result = await MolfileDraw.drawById(molPreview.id, molPreview.label);
      if (activeSolveEpoch !== solveEpoch) return;
      if (result.node) el.appendChild(result.node);
      if (result.ok) {
        setBadge('預存結構', '#EAF2ED', '#3D6B52');
      } else {
        setBadge('錯誤', '#F9EDED', '#9B4444');
        toast('結構繪製失敗，請確認 id 是否在 structures/index.json');
      }
    } catch (err) {
      setMainSolution(`❌ ${formatError(err.message)}`);
      setBadge('錯誤', '#F9EDED', '#9B4444');
    } finally {
      setBusy(false);
    }
    return;
  }

  if (!cfg.key) { openModal(); toast('請先設定 Gemini API Key'); return; }
  const textOnly = !hasImage && !!textQuestion;

  if (!hasImage && !textQuestion) {
    toast('請上傳題目圖片，或在「補充說明或者問題輸入」填寫題目內容');
    return;
  }

  document.getElementById('resultCard').classList.add('show');
  document.getElementById('chatInputWrap').classList.add('show');
  clearThreads();
  clearSolveValidation();
  clearQuestionAnalysisDebug();
  setBusy(true);
  window.__tokenAudit?.beginSession?.('solve');

  try {
    if (typeof window.SolutionCore === 'undefined') throw new Error('solution-core.js 未載入');
    if (!window.QuestionAnalysisPrompt?.SYSTEM
      || typeof window.buildQuestionAnalysisUserText !== 'function'
      || typeof window.parseQuestionAnalysis !== 'function'
      || typeof window.assembleSolveUserContent !== 'function') {
      throw new Error('兩段式提示詞未載入。請按 Ctrl+Shift+R 強制重新整理後再試。');
    }

    // 第一段：讀取文字／圖片，只產生本題解題備忘錄。
    setBadge('審題中…', '#F9F3E6', '#8A6D3B');
    const analysisUserText = window.buildQuestionAnalysisUserText(
      `${textQuestion}${questionNumberScope.directive}`,
      answerGuided ? { confirmedAnswer: refAnswer } : {}
    );
    const analysisMessages = textOnly
      ? [{ role: 'user', content: analysisUserText }]
      : [{
        role: 'user',
        content: [
          ...imgDataURLs.map(item => ({
            type: 'image_url',
            image_url: { url: item.dataUrl, detail: 'high' }
          })),
          { type: 'text', text: analysisUserText }
        ]
      }];
    const analysisReply = await callAPI(cfg, analysisMessages, window.QuestionAnalysisPrompt.SYSTEM, {
      temperature: 0.25,
      maxOutputTokens: 512,
      timeoutMs: hasImage ? 90000 : 45000,
      maxContinue: 0,
      tokenStage: 'question_analysis',
      responseFormat: {
        text: { mimeType: 'APPLICATION_JSON', schema: window.QuestionAnalysisPrompt.SCHEMA }
      }
    });
    const questionAnalysis = window.parseQuestionAnalysis(analysisReply.text);
    if (!questionAnalysis) {
      throw new Error('題目審題備忘錄格式不完整，請重新作答。');
    }
    const questionSource = `${textQuestion}${questionNumberScope.directive}`.trim() || '請以附圖為原題作答。';
    const auditCardSource = questionSource;
    const localAuditCardBlock = typeof window.buildLocalAuditCardBlock === 'function'
      ? window.buildLocalAuditCardBlock(auditCardSource, questionAnalysis.memo)
      : (typeof window.buildSelectedAuditCardBlock === 'function'
        ? window.buildSelectedAuditCardBlock(questionAnalysis.memo)
        : '');
    const notationEvidence = [questionSource, questionAnalysis.memo, localAuditCardBlock]
      .filter(Boolean).join('\n');
    window.__lastQuestionAnalysis = { ...questionAnalysis, localAuditCardBlock };
    window.__lastQuestionAnalysisRaw = analysisReply.text;
    window.__lastNotationEvidence = notationEvidence;
    renderQuestionAnalysisDebug(questionAnalysis, analysisReply.text, localAuditCardBlock);

    const scopeInput = questionNumberScope.directive || (typeof extractExplicitScopePhrase === 'function'
      ? extractExplicitScopePhrase([textQuestion, questionSource].filter(Boolean).join('\n'))
      : '');
    const formatRoute = typeof window.SolveSpec !== 'undefined' && window.SolveSpec.route
      ? window.SolveSpec.route(getSolveSpec(), questionSource, {
        forceStoichiometry: isForceStoichiometry(),
        forceCalcCompact: isCalcCompact()
      })
      : { id: 'plain', origin: 'auto', solveSpec: getSolveSpec(), forceStoichiometry: isForceStoichiometry(), forceCalcCompact: isCalcCompact() };
    const solveSpec = formatRoute.solveSpec;
    const advancedBlock = typeof window.SolveSpec !== 'undefined' && window.SolveSpec.buildActiveBlock
      ? window.SolveSpec.buildActiveBlock(formatRoute) : '';
    logInjectedSolveSpec(formatRoute, advancedBlock);

    const solveOpts = {
      textOnly,
      questionBody: questionSource,
      supplement: textQuestion,
      hasImage,
      imageCount: imgDataURLs.length,
      detailed: detailMode,
      scopeInput,
      refAnswer,
      refAnswerDeepCheckEnabled: isRefAnswerDeepCheckEnabled(),
      answerGuided,
      forceStoichiometry: formatRoute.forceStoichiometry,
      forceCalcCompact: formatRoute.forceCalcCompact,
      solveSpec,
      formatRoute,
      questionAnalysis,
      notationEvidence
    };

    // 第二段：主解題提示，接收備忘錄、進階設定與參考答案模式。
    const assembled = window.assembleSolveUserContent(
      questionSource,
      questionAnalysis.memo,
      advancedBlock,
      refAnswer,
      {
        verifyReference: solveOpts.refAnswerDeepCheckEnabled,
        answerGuided: solveOpts.answerGuided,
        localAuditCardBlock,
        mayHaveChoices: hasImage || hasExplicitChoiceOptions([questionSource, textQuestion].filter(Boolean).join('\n'))
      }
    );
    const fullUserText = assembled.fullText;
    if (textOnly) {
      apiMessages = [{
        role: 'user',
        content: fullUserText
      }];
    } else {
      const imageParts = imgDataURLs.map(item => ({
        type: 'image_url',
        image_url: { url: item.dataUrl, detail: 'high' }
      }));
      apiMessages = [{
        role: 'user', content: [
          ...imageParts,
          { type: 'text', text: fullUserText }
        ]
      }];
    }

    const responseSchema = buildSolveResponseSchema();
    const mainGenerationOptions = {
      temperature: 0.25,
      maxOutputTokens: 4096,
      timeoutMs: hasImage ? 180000 : 120000,
      maxContinue: 0,
      tokenStage: 'main_solve',
      responseFormat: {
        text: { mimeType: 'APPLICATION_JSON', schema: responseSchema }
      }
    };
    setBadge('撰寫詳解中…', '#F9F3E6', '#8A6D3B');
    const mainSolve = await callAPI(
      cfg,
      apiMessages,
      window.SolutionCore.buildSystem(),
      mainGenerationOptions
    );
    let reply = mainSolve.text;
    const truncated = mainSolve.truncated;
    window.__lastRawReply = reply;
    // 圖片題的選項可能在第一段 OCR／摘要遺失；只要主解題仍看得到圖片，
    // 就不可在本機刪除它輸出的選項分析。沒有 choice block 時不會顯示選項區。
    const prepareOptions = {
      allowChoices: hasImage || hasExplicitChoiceOptions([questionSource, textQuestion].filter(Boolean).join('\n')),
      notationEvidence
    };
    let prepared = window.SolutionCore.prepare(reply, prepareOptions);
    if (!prepared.ok) {
      console.warn('詳解 JSON 解析失敗，嘗試本機修復', prepared.reason, String(reply || '').slice(0, 600));
      prepared = window.SolutionCore.prepare(String(reply || '').replace(/```(?:json)?/gi, '').trim(), prepareOptions);
    }
    if (!prepared.ok) {
      const tip = truncated
        ? '詳解 JSON 可能被截斷。請再按一次解題。'
        : 'AI 回傳的 JSON 無法解析。請再試一次；若連續失敗請稍後再試。';
      throw new Error(`AI 詳解格式不完整，請重新作答。${tip}`);
    }
    let answerGuidedReview = { attempted: false, accepted: false, status: 'not_requested', note: '' };
    if (solveOpts.answerGuided) {
      answerGuidedReview = await reviewAnswerGuidedSolution(cfg, prepared, {
        images: imgDataURLs,
        questionBody: questionSource,
        refAnswer,
        questionAnalysis,
        localAuditCardBlock,
        prepareOptions
      });
      if (answerGuidedReview.accepted) {
        prepared = answerGuidedReview.prepared;
        reply = prepared.text;
      }
    }
    const notationRepair = await repairNotationIfNeeded(cfg, prepared, notationEvidence, prepareOptions);
    prepared = notationRepair.prepared;
    reply = prepared.text;
    // 本機算式驗算只作軟提醒，不觸發額外 AI 提示。
    const calculationAudit = auditCalculationDocument(prepared.document);
    const answerMatchesRef = () => !solveOpts.refAnswer
      || typeof window.answersMatch !== 'function'
      || window.answersMatch(reply, solveOpts.refAnswer);
    solveOpts.answerAlignAttempted = !!solveOpts.refAnswer;
    solveOpts.answerAligned = answerMatchesRef();

    const crowdAudit = typeof window.SolutionCore.auditCrowdedCalculations === 'function'
      ? window.SolutionCore.auditCrowdedCalculations(prepared.document)
      : { issues: [] };
    if (crowdAudit.issues.length) {
      console.warn('calculation 含多步算式（本機已盡力拆行）：', crowdAudit.issues);
    }

    solveOpts.calculationAudit = calculationAudit;
    solveOpts.notationAudit = prepared.notationAudit;
    solveOpts.answerGuidedReview = answerGuidedReview;
    solveOpts.crowdAudit = crowdAudit;
    solveOpts.structureIssues = typeof window.SolutionCore.auditRequiredSections === 'function'
      ? window.SolutionCore.auditRequiredSections(prepared.document) : [];
    solveOpts.answerAligned = answerMatchesRef();
    if (activeSolveEpoch !== solveEpoch) return;
    apiMessages.push({ role: 'assistant', content: reply });
    window.__lastCompiledReply = reply;
    await setMainSolution(prepared.document);
    renderSolveValidation(reply, solveOpts, solveOpts.refAnswer);
    setBadge('詳解完成', '#EAF2ED', '#3D6B52');
    if (solveOpts.refAnswer && (!solveOpts.answerAligned
      || (solveOpts.answerGuided && solveOpts.answerGuidedReview?.status !== 'supported'))) {
      toast(solveOpts.answerGuided
        ? '答案導向審核未通過，請查看上方核對提示'
        : '詳解未能對齊參考答案，請查看上方核對提示');
    }
    if (truncated) toast('詳解可能未寫完，可往下捲動或追問補完');
  } catch (err) {
    if (activeSolveEpoch !== solveEpoch) return;
    console.error('解題失敗', err);
    setMainSolution(`❌ ${formatError(err.message)}`);
    setBadge('錯誤', '#F9EDED', '#9B4444');
  } finally {
    window.__tokenAudit?.endSession?.();
    if (activeSolveEpoch === solveEpoch) setBusy(false);
  }
}

async function sendFollowUp() {
  if (!cfg.key || busy) return;
  const input = document.getElementById('chatInput');
  const text = input.value.trim();
  if (!text || !apiMessages.length) return;
  input.value = '';
  const block = appendFollowupUser(text);
  setBusy(true);
  window.__tokenAudit?.beginSession?.('followup');
  setBadge('回覆中…', '#F9F3E6', '#8A6D3B');
  try {
    const followUserText = typeof window.buildFollowUpUserText === 'function'
      ? window.buildFollowUpUserText(text)
      : text;

    apiMessages.push({ role: 'user', content: followUserText });
    const systemText = typeof window.getSystemPromptForFollowUp === 'function'
      ? await window.getSystemPromptForFollowUp(text)
      : await getSystemPromptForSolve(text);
    const genOpts = {
      temperature: 0.25,
      maxOutputTokens: 4096,
      timeoutMs: 90000,
      maxContinue: 1,
      tokenStage: 'followup',
      responseFormat: {
        text: { mimeType: 'APPLICATION_JSON', schema: buildSolveResponseSchema() }
      }
    };
    const { text: rawReply } = await callAPI(cfg, apiMessages, systemText, genOpts);
    const followupPrepareOptions = {
      allowChoices: true,
      notationEvidence: window.__lastNotationEvidence || ''
    };
    let prepared = window.SolutionCore.prepare(rawReply, followupPrepareOptions);
    if (!prepared.ok) throw new Error('追問回覆格式不完整，請再試一次。');
    const notationRepair = await repairNotationIfNeeded(
      cfg, prepared, followupPrepareOptions.notationEvidence, followupPrepareOptions
    );
    prepared = notationRepair.prepared;
    apiMessages.push({ role: 'assistant', content: prepared.text });
    await fillFollowupReply(block, prepared.document);
    setBadge('追問完成', '#EAF2ED', '#3D6B52');
  } catch (err) {
    apiMessages.pop();
    await fillFollowupReply(block, `❌ ${formatError(err.message)}`);
    setBadge('錯誤', '#F9EDED', '#9B4444');
  } finally {
    window.__tokenAudit?.endSession?.();
    setBusy(false);
  }
}

onProviderChange();
document.getElementById('chatInput').addEventListener('keydown', chatKeydown);
document.getElementById('textQuestionInput').addEventListener('input', () => {
  updateSolveButtonState();
  updateSolveSpecStatus();
});
document.getElementById('textQuestionInput').addEventListener('keydown', e => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); startSolve(); }
});
document.getElementById('answerInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); startSolve(); }
});
document.getElementById('questionNumberInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); startSolve(); }
});
renderChapterOptions();
document.querySelectorAll('#stoichiometryToggle, #calcCompactToggle, input[data-solve-type], input[data-chapter-id]').forEach((input) => {
  input.addEventListener('change', (event) => {
    if (event.target.dataset.chapterId && event.target.checked) {
      const selected = document.querySelectorAll('input[data-chapter-id]:checked');
      if (selected.length > 3) {
        event.target.checked = false;
        toast('章節類型最多可選 3 項。');
      }
    }
    updateSolveSpecStatus();
  });
});
updateSolveButtonState();
initSolveOptionToggles();
updateSolveSpecStatus();
if (!cfg.key) setTimeout(openModal, 400);

