/* 單一詳解核心：Gemini 只交付內容區塊，顯示語法由本機編譯。 */
(function (global) {
  'use strict';

  const BLOCK_TYPES = ['heading', 'paragraph', 'chemical_equation', 'calculation', 'reaction_table', 'choice'];
  const ELEMENTS = new Set('H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og'.split(' '));
  const CHEM_CANDIDATE = /(^|[^A-Za-z\\])((?:[A-Z][a-z]?\d*){1,6}(?:\((?:[A-Z][a-z]?\d*)+\)\d*)?(?:\^?\{?\d*[+-]\}?)?)(?=$|[^A-Za-z])/g;
  const STRUCTURE_NARRATIVE = /混成|鍵角|孤對電子|π\s*鍵|共振|路易斯|價電子|VSEPR|分子形狀|平面三角|直線型|四面體|三角錐/;
  const SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['blocks', 'answer'],
    properties: {
      blocks: {
        type: 'array', minItems: 1, maxItems: 20,
        items: {
          type: 'object', required: ['type', 'text'],
          additionalProperties: false,
          properties: {
            type: { type: 'string', enum: BLOCK_TYPES },
            text: { type: 'string' }
          }
        }
      },
      answer: { type: 'string' }
    }
  };

  // 唯一的化學計算符號規範：其他提示詞不得自行定義 n、W、V 或濃度的寫法。
  const QUANTITY_NOTATION = Object.freeze({
    amount: 'n',
    mass: 'W',
    volume: 'V'
  });
  const QUANTITY_NOTATION_PROMPT = '';

  function buildQuantityNotationPrompt(_mode) {
    return QUANTITY_NOTATION_PROMPT;
  }

  const SYSTEM_CORE = `依原題與原圖完整判斷後作答；備忘錄提供卡片、事實與完成清單，衝突時以原題為準，不得提及備忘錄。卡片中的 ORDER、GATE、CHECK 與 FORBID 都是必須執行的核對條件；先用原題資料完成適用的 GATE，再做依賴它的推導。門檻未通過時，停止所有依賴該門檻的後續計算並直接說明結論；資料不足時標明無法判定，不得猜測或外推。
只回傳指定 JSON；所有公式使用 AsciiMath。
先判斷原題是否明列選項；有選項時依序輸出「題意」「依據與推導」「選項分析」，保留原標籤並直接判斷，不重述選項原文；圖表中的成分標籤或編號除非題幹明列為選項，不得當作選項；無選項時輸出前兩者。
題意只用一兩句簡述核心考點、主要定義或定律與所求；定義或定律只點名，不解釋其內容。題意只說明題目要判斷或求出什麼，不可列已知量、設未知數、代入數字、寫方程式或推導，也不可解釋條件、描述因果或進行判斷；不要在 paragraph 內重複「題意：」等章節標題。原題條件與必要判斷須放在「依據與推導」中使用。
  依據與推導保留必要的原理、計算與結果，並按獨立判斷拆成多個 paragraph；每個 paragraph 只說一個理由或關係。先依 TARGET/CHECKS 找出會影響子問或選項的共用關係與量，只計算必要者；在判斷前完成相關 CHECKS。共用結果若用於多個結論，先以適用的守恆、定義、單位或題圖條件核對一次，再引用於選項分析。簡單題只保留直接依據與必要算式；多步、易混淆或多選題保留完整關鍵推導。避免重述題目、重複同一結論或為每個選項重算共用量。中文說明寫 paragraph；calculation 只放一條完整 AsciiMath 算式。物種與選項標記須忠於原題，不得自行改名；中文杯別或物種名稱放在相鄰 paragraph，不放入 AsciiMath。每條算式只處理一個目標，包含量名、關係式與結果；長推導按子目標拆成有名稱的短式，不可把同一等式拆成零碎區塊或讓等號單獨成行。優先選用高中層級的最短等價關係；已有直接比例或守恆式時，不再引入額外未知量或重算同一量。
選項分析逐項給出正誤與最必要依據，不重複選項內容。
比較、排序、比例、百分率或速率題，須列出足以判定正誤的量或關係。`;

  const SYSTEM_CALC = '';

  const ASCIIMATH_OUTPUT_RULES = '';

  const SYSTEM = SYSTEM_CORE + SYSTEM_CALC + ASCIIMATH_OUTPUT_RULES;

  function buildSystem() { return SYSTEM; }

  /** 供答案比對與 API 記錄使用的純文字摘要；視覺排版只由 ascii-solution-render.js 負責。 */
  function compilePlainDocument(doc) {
    if (!doc || !Array.isArray(doc.blocks)) return '';
    const lines = [];
    doc.blocks.forEach((block) => {
      if (!block || !block.type) return;
      if (block.type === 'heading') lines.push(`// ${clean(block.text)}`);
      else if (block.type === 'choice') lines.push(`(${clean(block.label)}) ${clean(block.text)}`);
      else if (block.type === 'reaction_table') lines.push(clean(block.text));
      else lines.push(clean(block.expression || block.text));
    });
    if (clean(doc.answer)) lines.push(`@@ANSWER@@${answerText(doc.answer)}`);
    return lines.filter(Boolean).join('\n');
  }

  /**
   * JSON／API 解析會把 \times 的 \t 吃成 tab，畫面變「imes」。
   * 此函式作用於「已解析的字串內容」（不是 JSON 原文）。
   */
  function restoreEatenLatexCommands(value) {
    let s = String(value || '');
    // \times 被 JSON 吃成 tab+imes；用 split 還原，且不可再把「\times 裡的 imes」重寫一次
    s = s.split(String.fromCharCode(9) + 'imes').join('\\times');
    s = s.split(String.fromCharCode(9) + 'Imes').join('\\times');
    s = s.split(String.fromCharCode(9) + 'ext{').join('\\text{');
    // \frac / \fallingdotseq 的 \f 被 JSON 吃成 form feed
    s = s.split(String.fromCharCode(12) + 'rac{').join('\\frac{');
    s = s.split(String.fromCharCode(12) + 'allingdotseq').join('\\approx');
    s = s.replace(/\ballingdotseq\b/g, '\\approx');
    s = s.replace(/\\fallingdotseq\b/g, '\\approx');
    s = s.replace(/\r(?=mmathrm|mathrm|ightarrow|ightleftharpoons\b|ight\b)/g, '\\r');
    // 模型常把攝氏寫成不存在的 \textdegreeC；統一成一般字元，
    // 後續若在 calculation 會自然進入數學渲染，若在敘述也不會裸露指令。
    s = s.replace(/\\textdegree\s*(?:\{\s*\})?\s*([CFK])?\b/gi, (_, unit) => `°${unit || ''}`);
    s = s.replace(/\\Delta\b/g, 'Δ');
    // 僅補「單位後殘字」Mimes0.02，禁止匹配 \times 內部的 imes
    s = s.replace(/([MLKg}])imes(?=\d)/g, '$1\\times');
    s = s.replace(/(^|[^\\A-Za-z])imes(?=\d)/g, '$1\\times');
    s = s.replace(/×/g, '\\times ');
    s = s.replace(/÷/g, '\\div ');
    s = s.replace(/≈/g, '\\approx ');
    return s;
  }

  /** 作用於 API 回傳的 JSON 原文：tab+imes 要寫成 \\times 才能被 JSON.parse 成 \times。 */
  function restoreEatenLatexInJsonSource(value) {
    let s = String(value || '');
    s = s.split(String.fromCharCode(9) + 'imes').join('\\\\times');
    s = s.split(String.fromCharCode(9) + 'Imes').join('\\\\times');
    s = s.split(String.fromCharCode(9) + 'ext{').join('\\\\text{');
    s = s.split(String.fromCharCode(12) + 'rac{').join('\\\\frac{');
    s = s.split(String.fromCharCode(12) + 'allingdotseq').join('\\\\approx');
    s = s.replace(/\ballingdotseq\b/g, '\\\\approx');
    s = s.replace(/([MLKg}])imes(?=\d)/g, '$1\\\\times');
    s = s.replace(/(^|[^\\A-Za-z])imes(?=\d)/g, '$1\\\\times');
    return s;
  }

  function deepRestoreLatex(value) {
    if (typeof value === 'string') return restoreEatenLatexCommands(value);
    if (Array.isArray(value)) return value.map(deepRestoreLatex);
    if (value && typeof value === 'object') {
      const out = {};
      Object.keys(value).forEach((key) => { out[key] = deepRestoreLatex(value[key]); });
      return out;
    }
    return value;
  }

  function escapeLatexBackslashesForJson(text) {
    let repaired = '';
    let inString = false;
    for (let i = 0; i < text.length; i += 1) {
      const char = text[i];
      if (char === '"') {
        const escaped = countTrailingEscapes(text, i - 1) % 2 === 1;
        if (!escaped) inString = !inString;
      }
      if (inString && char === '\\') {
        const next = text[i + 1] || '';
        const jsonEscape = /["\\/bfnrt]/.test(next) && !(/[bfnrt]/.test(next) && /[A-Za-z]/.test(text[i + 2] || ''));
        const unicodeEscape = next === 'u' && /^[0-9a-f]{4}$/i.test(text.slice(i + 2, i + 6));
        if (!jsonEscape && !unicodeEscape) repaired += '\\';
      }
      repaired += char;
    }
    return repaired;
  }

  function countTrailingEscapes(text, index) {
    let n = 0;
    for (let i = index; i >= 0 && text[i] === '\\'; i -= 1) n += 1;
    return n;
  }

  /** 補齊被截斷的 JSON：關閉字串與括號，並去掉殘缺的最後一個欄位。 */
  function closeTruncatedJson(text) {
    let s = String(text || '');
    let inString = false;
    for (let i = 0; i < s.length; i += 1) {
      if (s[i] === '"' && countTrailingEscapes(s, i - 1) % 2 === 0) inString = !inString;
    }
    if (inString) s += '"';
    // 去掉截斷造成的殘缺屬性：,"ans 或 ,"answer":"A 或 ,"text":"…
    s = s
      .replace(/,\s*"[^"]*"\s*:\s*"[^"]*"?\s*$/g, '')
      .replace(/,\s*"[^"]*"\s*:\s*$/g, '')
      .replace(/,\s*"[^"]*"?\s*$/g, '');
    const stack = [];
    inString = false;
    for (let i = 0; i < s.length; i += 1) {
      const ch = s[i];
      if (ch === '"' && countTrailingEscapes(s, i - 1) % 2 === 0) {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === '{' || ch === '[') stack.push(ch);
      else if (ch === '}' || ch === ']') {
        if (stack.length) stack.pop();
      }
    }
    while (stack.length) s += stack.pop() === '{' ? '}' : ']';
    return s;
  }

  function tryParseJsonText(text) {
    const attempts = [
      text,
      escapeLatexBackslashesForJson(text),
      closeTruncatedJson(text),
      closeTruncatedJson(escapeLatexBackslashesForJson(text))
    ];
    for (const candidate of attempts) {
      try {
        const parsed = JSON.parse(candidate);
        if (parsed && typeof parsed === 'object') return parsed;
      } catch (_) { /* next */ }
    }
    return null;
  }

  function parse(raw) {
    if (raw && typeof raw === 'object') return deepRestoreLatex(raw);
    let text = restoreEatenLatexInJsonSource(String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, ''));
    const first = text.indexOf('{');
    if (first < 0) return null;
    text = text.slice(first);
    const parsed = tryParseJsonText(text);
    return parsed ? deepRestoreLatex(parsed) : null;
  }

  function clean(value) {
    return String(value || '').replace(/[\r\n]+/g, ' ').trim();
  }

  function stripHtmlData(source) {
    let text = String(source || '');
    for (let pass = 0; pass < 8 && /\\htmlData\b/i.test(text); pass += 1) {
      let out = '';
      let index = 0;
      while (index < text.length) {
        const start = text.indexOf('\\htmlData', index);
        if (start < 0) { out += text.slice(index); break; }
        out += text.slice(index, start);
        const metaOpen = text.indexOf('{', start + 9);
        if (metaOpen < 0 || metaOpen > start + 12) {
          index = start + 9;
          continue;
        }
        const meta = readBalancedGroup(text, metaOpen);
        if (!meta) {
          const close = text.indexOf('}', metaOpen + 1);
          index = close >= 0 ? close + 1 : text.length;
          continue;
        }
        if (text[meta.end] !== '{') { index = meta.end; continue; }
        const body = readBalancedGroup(text, meta.end);
        if (!body) {
          out += text.slice(meta.end + 1);
          index = text.length;
          continue;
        }
        out += body.body;
        index = body.end;
      }
      if (out === text) break;
      text = out;
    }
    return text
      .replace(/\\?htmlData(?:\{[^{}]*\})?/gi, '')
      .replace(/\bhtmlDatanot\b/gi, '');
  }

  function stripQuantityCommas(value) {
    return String(value || '')
      .replace(/(\d+(?:\.\d+)?)[\s\u00a0\u3000]*[,，、][\s\u00a0\u3000\r\n]*(mmHg|mmol|mol|mL|mg|kg|atm|kPa|Pa|min|h|A|C|M|L|g|s)\b/g, '$1 $2')
      .replace(/(\d+(?:\.\d+)?)[\s\u00a0\u3000]+(mmHg|mmol|mol|mL|mg|kg|atm|kPa|Pa|min|h|A|C|M|L|g|s)\b/g, '$1 $2');
  }

  function fullwidth(value) {
    return stripQuantityCommas(clean(value))
      .replace(/\.{3,}/g, '……')
      .replace(/[，,]\s*[；;]/g, '；').replace(/[；;]\s*[，,]/g, '；')
      .replace(/,/g, '，').replace(/;/g, '；').replace(/:/g, '：')
      .replace(/\?/g, '？').replace(/!/g, '！')
      .replace(/\(([^()]*)\)/g, '（$1）')
      .replace(/([，。；：？！])\1+/g, '$1')
      .replace(/\s+([，。；：？！])/g, '$1');
  }

  function isChemicalToken(value) {
    const token = String(value || '').replace(/\^?\{?\d*[+-]\}?$/, '');
    const symbols = token.match(/[A-Z][a-z]?/g) || [];
    if (!symbols.length || /^(?:M|L|K|A|B|C|D|E)$/.test(value)) return false;
    return symbols.every((symbol) => ELEMENTS.has(symbol));
  }

  function abstractAcidLatex(value) {
    const token = String(value || '').replace(/\s+/g, '').replace(/[⁺]/g, '+').replace(/[⁻−]/g, '-');
    const match = token.match(/^(H\d*A|HA|A)(?:\^?\{?(\d*)([+-])\}?)?$/);
    if (!match || (match[1] === 'A' && !match[3])) return '';
    const base = match[1].replace(/^H(\d+)A$/, 'H_{$1}A');
    const charge = match[3] ? `^{${match[2] || ''}${match[3]}}` : '';
    return `\\mathrm{${base}}${charge}`;
  }

  function normalizeEquilibriumSymbols(value) {
    return String(value || '')
      .replace(/\\leftrightarrow|\\rightleftharpoons/g, '⇌')
      .replace(/↔|<->/g, '⇌')
      .replace(/\bpK\s*_?\s*(?:\{\s*)?(\d+)\s*\}?/g, 'pK_{a$1}')
      // 不可吞掉後面的 }（否則 \dfrac{K_w}{K_a} 會被拆壞）
      .replace(/\b(p?K)_?(sp|[abcwp])(\d*)\b/g,
        (_, symbol, family, index) => `${symbol.startsWith('p') ? 'pK' : 'K'}_{${family}${index}}`);
  }

  function normalizeChemToken(value) {
    let token = String(value || '').replace(/[⁺]/g, '+').replace(/[⁻−]/g, '-');
    const ion = token.match(/^([A-Z][a-z]?)(\d+)([+-])$/);
    if (ion) token = `${ion[1]}^${ion[2]}${ion[3]}`;
    return token;
  }

  const UNICODE_SUBSCRIPT_DIGITS = Object.freeze({ '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9' });
  const UNICODE_SUPERSCRIPT_DIGITS = Object.freeze({ '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁺': '+', '⁻': '-' });

  function normalizeChemicalFormulaDigits(value) {
    const token = String(value || '');
    if (!isChemicalToken(token)) return token;
    return token
      .replace(/([A-Z][a-z]?)(\d+)/g, '$1_$2')
      .replace(/\)(\d+)/g, ')_$1');
  }

  /** 集中處理可由語法確定的化學式、電荷與數學上下標；不猜測缺失物種。 */
  function normalizeScientificNotation(value) {
    let text = String(value || '')
      .replace(/[₀₁₂₃₄₅₆₇₈₉]/g, (ch) => `_${UNICODE_SUBSCRIPT_DIGITS[ch]}`)
      .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]/g, (ch) => `^${UNICODE_SUPERSCRIPT_DIGITS[ch]}`);
    text = text.replace(CHEM_CANDIDATE, (whole, prefix, token) => (
      prefix + normalizeChemicalFormulaDigits(normalizeChemToken(token))
    ));
    // 電荷必須整體留在同一個上標群組；一般 x^2 不會命中。
    text = text
      .replace(/([A-Z][A-Za-z0-9_()]*)\^\s*(\d+)([+-])(?=\s|$|[),.;:])/g, '$1^($2$3)')
      .replace(/([A-Z][A-Za-z0-9_()]*)\^\s*([+-])(?=\s|$|[),.;:])/g, '$1^($2)');
    return text;
  }

  function normalizeChemMarkup(value) {
    let text = String(value || '');
    for (let i = 0; i < 3; i += 1) {
      const next = text.replace(/\\ce\s*\{\s*\\ce\s*\{([^{}]+)\}\s*\}?/g, '\\ce{$1}');
      if (next === text) break;
      text = next;
    }
    return text.replace(/\\ce\s*\{([^{}]+)\}/g, (_, token) => `\\ce{${normalizeChemToken(token)}}`);
  }

  function formatText(value, state) {
    const stash = [];
    const keep = (value) => {
      const key = `\uE200${'x'.repeat(stash.length + 1)}\uE201`;
      stash.push(value);
      return key;
    };
    let text = stripHtmlData(clean(normalizeEquilibriumSymbols(normalizeChemMarkup(restoreEatenLatexCommands(value)))));
    text = normalizeConcentrationNotation(text);
    text = stripQuantityCommas(text);
    text = text.replace(/\$([^$]+)\$/g, (whole, body) => {
      let latex = normalizeEquilibriumSymbols(normalizeChemMarkup(body)).trim();
      latex = stripQuantityCommas(latex);
      const ce = latex.match(/^\\ce\{([^{}]+)\}$/);
      if (ce) return keep(chemistry(ce[1]));
      const acid = abstractAcidLatex(latex);
      if (acid) return keep(math(acid));
      if (isChemicalToken(latex)) return keep(chemistry(latex));
      if (/[=≈]|(?:mol|mL|L|M|mg|kg|atm|kPa|Pa|mmHg)\b/i.test(latex)) return keep(math(calculation(latex, state)));
      return keep(math(latex));
    })
      // 敘述文字中的化學量也必須顯示下標；唯一轉換規則仍由
      // normalizeQuantityNotation() 提供，避免 paragraph／choice 另有一套寫法。
      .replace(/\b([nWV]|m)\s*[（(]\s*([^()（）]+)\s*[）)]/g, (whole) =>
        keep(math(normalizeQuantityNotation(whole))))
      .replace(/\\ce\s*\{([^{}]+)\}/g, (_, token) => keep(chemistry(token)))
      .replace(/\[([^\]]+)\]/g, (whole, token) => {
        const acid = abstractAcidLatex(token);
        if (acid) return keep(math(`[${acid}]`));
        return isChemicalToken(token) ? keep(math(`[\\ce{${normalizeChemToken(token)}}]`)) : whole;
      })
      .replace(/\bp?K_\{(?:sp|[abcwp])\d*\}/g, (symbol) => keep(math(symbol)))
      .replace(/(^|[^A-Za-z\\])((?:H\d*A|HA)(?:\^?\{?\d*[+\-−⁻]\}?)?|A(?:\^?\{?\d+[+\-−⁻]\}?|[+\-−⁻]))(?=$|[^A-Za-z])/g, (whole, prefix, token) => {
        const latex = abstractAcidLatex(token);
        return latex ? prefix + keep(math(latex)) : whole;
      })
      .replace(CHEM_CANDIDATE, (whole, prefix, token) => (
        isChemicalToken(token) ? prefix + keep(chemistry(token)) : whole
      ));
    // 裸數字、科學記號保留給 AsciiMath 詳解 renderer 處理。
    text = fullwidth(text);
    stash.forEach((item, index) => { text = text.replace(`\uE200${'x'.repeat(index + 1)}\uE201`, item); });
    return repairInlineSlashFractions(text);
  }

  function splitNarrative(value) {
    const sentences = clean(value).match(/[^。！？；;]+[。！？；;]?/g) || [];
    const lines = [];
    sentences.forEach((sentence) => {
      if (/\$[^$]+\$/.test(sentence)) { lines.push(sentence.trim()); return; }
      const equals = (sentence.match(/[=＝]/g) || []).length;
      if (equals < 2) { lines.push(sentence.trim()); return; }
      const parts = sentence.match(/[^,，]+[,，]?/g) || [];
      let prose = '';
      parts.forEach((part) => {
        if (!/[=＝]/.test(part)) { prose += part; return; }
        if (prose.trim()) {
          lines.push(prose.trim());
          prose = '';
        }
        lines.push(part.trim());
      });
      if (prose.trim()) lines.push(prose.trim());
    });
    return lines;
  }

  function formatNarrativeLine(value, state) {
    const source = clean(normalizeEquilibriumSymbols(normalizeChemMarkup(value)));
    if (STRUCTURE_NARRATIVE.test(source)) return [formatText(source, state)];
    if (/->|→|\\rightarrow|<=>|⇌/.test(source)) {
      const terminal = (source.match(/[，。；：？！]+$/) || [''])[0];
      const body = terminal ? source.slice(0, -terminal.length) : source;
      const colon = Math.max(body.lastIndexOf('：'), body.lastIndexOf(':'));
      const prefix = colon >= 0 ? body.slice(0, colon + 1) : '';
      const equations = splitChemicalEquations(body.slice(colon + 1));
      if (prefix && equations.length === 1) {
        return [`${formatText(prefix, state)}${chemistry(equations[0])}${fullwidth(terminal)}`];
      }
      const lines = [];
      if (prefix) lines.push(formatText(prefix, state));
      equations.forEach((equation, index) => {
        const suffix = index === equations.length - 1 ? fullwidth(terminal) : '';
        const rendered = chemistry(equation);
        if (rendered) lines.push(`${rendered}${suffix}`);
      });
      return lines.filter(Boolean);
    }
    if (/\$[^$]+\$/.test(source)) {
      const tokens = source.split(/(\$[^$]+\$)/).filter((part) => part !== '');
      const calcCount = tokens.filter((part) => /^\$/.test(part) && /[=≈]/.test(part)).length;
      if (calcCount >= 2) {
        const lines = [];
        let prose = '';
        tokens.forEach((token) => {
          if (/^\$/.test(token) && /[=≈]/.test(token)) {
            if (prose.trim()) {
              lines.push(formatText(prose, state));
              prose = '';
            }
            const inner = token.replace(/^\$|\$$/g, '');
            splitCalculation(inner).forEach((part) => {
              const rendered = math(calculation(part, state));
              if (rendered) lines.push(rendered);
            });
          } else {
            prose += token;
          }
        });
        if (prose.trim()) lines.push(formatText(prose, state));
        return lines.filter(Boolean);
      }
      return [formatText(source, state)];
    }
    if (!/[=＝]/.test(source)) return [formatText(source, state)];
    const candidates = [
      source.search(/\[[^\]]+\]\s*(?:[=＝/×＊÷*+\-])/),
      source.search(/\b(?:p?K_\{(?:sp|[abcwp])\d*\}|pH)\s*[=＝]/),
      source.search(/\b(?:m|n)\s*(?:_\{|\(|_)/i),
      // 次方式（x^2、10^-5 等）出現在敘述中 → 導入數學通道，避免上標破裂
      source.search(/[A-Za-z0-9]\s*\^\s*\{?[-+]?\d/),
      source.search(/\b(?:pH|[rvkmnxyCt])(?:_?\d+)?\s*(?:_[^=＝\s]+)?\s*(?:[=＝/×＊÷*])/i),
      // 5.20-1.28=3.92 這類加減乘除鏈，避免只抓到後面的 3.92/56
      // 運算子字元類把 - 放開頭，避免 *÷ 變成範圍誤含小數點
      source.search(/\d+(?:\.\d+)?\s*[-+−×＊÷*/]\s*\d+(?:\.\d+)?/),
      source.search(/\d+(?:\.\d+)?(?:\s*[A-Za-z]+(?:\s*\^?\s*-?\d+)?)?\s*(?:[/×＊÷*]|\^\s*\d+\s*[=＝])/),
      source.search(/\d+(?:\.\d+)?(?:\s*(?:g|mol|mL|L|M))?\s*[=＝]/)
    ].filter((index) => index >= 0);
    if (!candidates.length) return [formatText(source, state)];
    let start = Math.min(...candidates);
    if (start > 0 && source[start - 1] === '(') {
      const close = source.indexOf(')', start);
      if (close > start && /^\s*\//.test(source.slice(close + 1))) start -= 1;
    }
    let end = source.length;
    const terminal = (source.match(/[，。；：？！]+$/) || [''])[0];
    if (terminal) end -= terminal.length;
    const tail = source.slice(start);
    const proseTail = tail.search(/[,，;；](?=[^,，;；]*[\u4e00-\u9fff])/);
    if (proseTail >= 0) end = Math.min(end, start + proseTail);
    const chineseTail = tail.search(/[\u4e00-\u9fff]/);
    if (chineseTail > 0) end = Math.min(end, start + chineseTail);
    const punctuation = source.slice(end);
    const calcState = Object.assign({}, state, {
      narrativePrefix: source.slice(0, start),
      narrativeLine: source
    });
    const calcParts = splitCalculation(source.slice(start, end));
    if (calcParts.length > 1) {
      const lines = [];
      const lead = formatText(source.slice(0, start), state);
      if (lead) lines.push(lead);
      calcParts.forEach((part, index) => {
        const suffix = index === calcParts.length - 1 ? formatText(punctuation, state) : '';
        const rendered = math(calculation(part, calcState));
        if (rendered) lines.push(`${rendered}${suffix}`);
      });
      return lines.filter(Boolean).flatMap((line) => breakAdjacentMathIslands(line).split('\n'));
    }
    return breakAdjacentMathIslands(`${formatText(source.slice(0, start), state)}${math(calculation(source.slice(start, end), calcState))}${formatText(punctuation, state)}`).split('\n').filter(Boolean);
  }

  function formatNarrative(value, state) {
    return splitNarrative(value)
      .flatMap((line) => formatNarrativeLine(line, state))
      .flatMap((line) => breakAdjacentMathIslands(repairInlineSlashFractions(line)).split('\n'))
      .map((line) => line.trim())
      .filter(Boolean);
  }

  function normalizeChoice(block) {
    let label = clean(block?.label);
    let text = clean(block?.text);
    if (!label) {
      const prefixed = text.match(/^\s*(?:\(([^()\s]{1,16})\)|（([^（）\s]{1,16})）|\[([^\[\]\s]{1,16})\])\s*(.*)$/);
      if (prefixed) {
        label = clean(prefixed[1] || prefixed[2] || prefixed[3]);
        text = clean(prefixed[4]);
      }
    }
    if (!label || !text) return null;
    const verdict = clean(block?.verdict);
    if (verdict && !text.includes(verdict)) text = `${text.replace(/[，,；;：:]\s*$/, '')}，${verdict}`;
    return { label, text };
  }

  function choiceMarker(label, text) {
    return `@@CHOICE[${String(label).replace(/[\]\r\n]/g, '')}]@@ ${text}`;
  }

  function replaceLatexCommandGroups(source, commandRe, groupCount, mapper) {
    let text = String(source || '');
    let out = '';
    let index = 0;
    const re = new RegExp(String.raw`\\(?:${commandRe})\b`, 'g');
    let match;
    while ((match = re.exec(text))) {
      out += text.slice(index, match.index);
      let cursor = re.lastIndex;
      const groups = [];
      while (groups.length < groupCount) {
        while (/\s/.test(text[cursor] || '')) cursor += 1;
        if (text[cursor] !== '{') break;
        const group = readBalancedGroup(text, cursor);
        if (!group) break;
        groups.push(group.body);
        cursor = group.end;
      }
      if (groups.length === groupCount) {
        out += mapper(groups, match[0]);
        index = cursor;
        re.lastIndex = cursor;
      } else {
        out += match[0];
        index = re.lastIndex;
      }
    }
    return out + text.slice(index);
  }

  function latexToAsciiMath(value) {
    let text = stripHtmlData(clean(restoreEatenLatexCommands(value)))
      .replace(/^\s*\$+\s*|\s*\$+\s*$/g, '');
    for (let pass = 0; pass < 4; pass += 1) {
      const next = replaceLatexCommandGroups(text, 'd?frac|tfrac', 2, (groups) =>
        `frac(${latexToAsciiMath(groups[0])})(${latexToAsciiMath(groups[1])})`);
      if (next === text) break;
      text = next;
    }
    text = replaceLatexCommandGroups(text, 'sqrt', 1, (groups) => `sqrt(${latexToAsciiMath(groups[0])})`);
    text = replaceLatexCommandGroups(text, 'ce', 1, (groups) => latexToAsciiMath(groups[0]));
    text = replaceLatexCommandGroups(text, 'mathrm|text', 1, (groups) => groups[0]);
    return text
      .replace(/\\left|\\right/g, '')
      .replace(/\\,/g, ' ')
      .replace(/\\times\b|×|＊/g, ' xx ')
      .replace(/\\div\b|÷/g, ' / ')
      .replace(/\\approx\b|≈|\\fallingdotseq\b/g, ' approx ')
      .replace(/\\leq?\b|≤/g, ' <= ')
      .replace(/\\geq?\b|≥/g, ' >= ')
      .replace(/\\rightarrow\b|\\to\b|→/g, ' -> ')
      .replace(/\\leftrightarrow\b|\\rightleftharpoons\b|⇌|↔/g, ' <-> ')
      .replace(/_\{([^{}]+)\}/g, (_, body) => body.length > 1 ? `_(${body})` : `_${body}`)
      .replace(/\^\{([^{}]+)\}/g, (_, body) => `^(${body})`)
      .replace(/\\([A-Za-z]+)\b/g, '$1')
      .replace(/[{}]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function sanitizeAsciiMathText(value) {
    const source = clean(value).replace(/\$+([^$]+?)\$+/g, (_, body) => latexToAsciiMath(body));
    const normalized = normalizeSpeciesVariableSubscripts(normalizeScientificNotation(normalizeQuantityNotation(source)));
    return /\\(?:d?frac|tfrac|sqrt|ce|mathrm|text|times|approx|rightarrow|leftrightarrow|rightleftharpoons)\b/.test(normalized)
      ? latexToAsciiMath(normalized)
      : normalized;
  }

  function normalizeAsciiDocumentFields(document) {
    if (!document || !Array.isArray(document.blocks)) return document;
    let section = '';
    const blocks = document.blocks.map((block) => {
      if (!block || typeof block !== 'object') return block;
      const next = { ...block };
      if (next.type === 'heading') {
        next.text = fullwidth(next.text).replace(/^[【\[]|[】\]]$/g, '').replace(/[。；]+$/, '');
        section = next.text;
        return next;
      }
      ['text', 'expression'].forEach((key) => {
        if (typeof next[key] !== 'string') return;
        next[key] = sanitizeAsciiMathText(next[key]);
      });
      return next;
    });
    return { ...document, blocks, answer: clean(document.answer) };
  }

  function ensureCoreHeadings(blocks) {
    if (!Array.isArray(blocks)) return blocks;
    const aliases = new Map([
      ['題意', '題意'], ['已知與目標', '題意'], ['已知條件', '題意'],
      ['依據與推導', '依據與推導'], ['依據', '依據與推導'], ['推導', '依據與推導'], ['解題步驟', '依據與推導'],
      ['選項分析', '選項分析'], ['選項判斷', '選項分析']
    ]);
    const hasChoice = blocks.some((block) => block?.type === 'choice');
    const sections = { '題意': [], '依據與推導': [], '選項分析': [] };
    let section = '題意';
    blocks.forEach((block) => {
      if (!block) return;
      if (block.type === 'heading') {
        const canonical = aliases.get(clean(block.text));
        if (canonical) section = canonical;
        return;
      }
      if (block.type === 'choice') section = '選項分析';
      // 模型漏標「依據與推導」時，第一條公式起一律視為推導內容。
      if (section === '題意' && ['chemical_equation', 'calculation', 'reaction_table'].includes(block.type)) section = '依據與推導';
      sections[section].push(block);
    });
    const next = [
      { type: 'heading', text: '題意' }, ...sections['題意'],
      { type: 'heading', text: '依據與推導' }, ...sections['依據與推導']
    ];
    if (hasChoice) next.push({ type: 'heading', text: '選項分析' }, ...sections['選項分析']);
    return next;
  }

  function normalizeDocument(value, options = {}) {
    const normalizeBlocks = (blocks) => {
      const visible = options.allowChoices === false
        ? blocks.filter((block) => block?.type !== 'choice' && !(block?.type === 'heading' && clean(block.text) === '選項分析'))
        : ensureCoreHeadings(blocks);
      return normalizeAsciiDocumentFields({ blocks: visible, answer: '' }).blocks;
    };
    const source = Array.isArray(value) && value.length === 1 ? value[0] : value;
    if (!source || typeof source !== 'object') return null;
    if (Array.isArray(source.blocks)) return normalizeAsciiDocumentFields({ ...source, blocks: normalizeBlocks(source.blocks) });
    const blocks = [];
    ['paragraph', 'chemical_equation', 'calculation'].forEach((type) => {
      const items = Array.isArray(source[type]) ? source[type] : [source[type]];
      items.filter(Boolean).forEach((item) => blocks.push({ type, ...(typeof item === 'string' ? { text: item } : item) }));
    });
    const choices = Array.isArray(source.choice) ? source.choice : (source.choice ? [source.choice] : []);
    if (options.allowChoices !== false) choices.forEach((item) => blocks.push({ type: 'choice', ...(item || {}) }));
    return blocks.length ? normalizeAsciiDocumentFields({ blocks: normalizeBlocks(blocks), answer: source.answer || '' }) : null;
  }

  function auditRequiredSections(document) {
    const headings = (document?.blocks || [])
      .filter((block) => block?.type === 'heading')
      .map((block) => clean(block.text));
    const required = ['題意', '依據與推導'];
    const issues = required.filter((name) => !headings.includes(name)).map((name) => `缺少「${name}」`);
    const hasChoices = (document?.blocks || []).some((block) => block?.type === 'choice');
    if (hasChoices && !headings.includes('選項分析')) issues.push('選擇題缺少「選項分析」');
    return issues;
  }

  function math(value) {
    const body = clean(value).replace(/^\$+|\$+$/g, '').trim();
    return body ? `$${body}$` : '';
  }

  function chemistry(value) {
    let body = clean(normalizeChemMarkup(value)).replace(/^\\ce\s*\{?|\}$/g, '').trim()
      .replace(/⇌|↔|<->|\\leftrightarrow|\\rightleftharpoons/g, '<=>').replace(/→/g, '->').replace(/\\rightarrow/g, '->').replace(/\\to\b/g, '->');
    body = body.replace(CHEM_CANDIDATE, (whole, prefix, token) => prefix + (isChemicalToken(token) ? normalizeChemToken(token) : token));
    if (!body) return '';
    // mhchem <=> 會畫成過長雙箭頭；改拆成兩側 \\ce + 短字元 ⇌
    if (/\s*<=>\s*/.test(body)) {
      const sides = body.split(/\s*<=>\s*/).map((s) => s.trim()).filter(Boolean);
      if (sides.length >= 2) {
        return `$${sides.map((side) => `\\ce{${side}}`).join(' ⇌ ')}$`;
      }
    }
    return `$\\ce{${body}}$`;
  }

  /** 多條反應式黏在同一字串時拆開；每式之後各自成行。 */
  function isLikelyReactantSide(value) {
    const source = String(value || '').trim();
    if (!source || /->|<=>/.test(source)) return false;
    if (!/^[A-Z\\]/.test(source)) return false;
    let depth = 0;
    for (let i = 0; i < source.length; i += 1) {
      if (source[i] === '(') depth += 1;
      else if (source[i] === ')') {
        depth -= 1;
        if (depth < 0) return false;
      }
    }
    return depth === 0;
  }

  function findNextReactionStart(mid) {
    let depth = 0;
    let best = -1;
    let bestScore = -1;
    for (let i = 1; i < mid.length; i += 1) {
      const ch = mid[i];
      if (ch === '(') { depth += 1; continue; }
      if (ch === ')') { depth = Math.max(0, depth - 1); continue; }
      if (depth !== 0 || !/[A-Z]/.test(ch)) continue;
      const prev = mid[i - 1];
      if (!(/\s/.test(prev) || /[0-9a-z)}]/.test(prev))) continue;
      const left = mid.slice(0, i).trim();
      const rest = mid.slice(i).trim();
      if (!left || !isLikelyReactantSide(rest)) continue;
      let score = 0;
      if (/\+/.test(rest)) score += 2;
      if (/\+/.test(left)) score += 2;
      if (/\s/.test(prev) || /[0-9)]/.test(prev)) score += 1;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    return best;
  }

  function splitChemicalEquations(value) {
    const source = clean(value)
      .replace(/⇌|↔|<->|\\leftrightarrow|\\rightleftharpoons/g, '<=>')
      .replace(/→|\\rightarrow|\\to\b/g, '->');
    if (!source) return [];
    const arrows = [...source.matchAll(/->|<=>/g)];
    if (arrows.length < 2) return [source];
    const starts = [0];
    for (let index = 0; index < arrows.length - 1; index += 1) {
      const afterArrow = arrows[index].index + arrows[index][0].length;
      const beforeNext = arrows[index + 1].index;
      const mid = source.slice(afterArrow, beforeNext);
      const offset = findNextReactionStart(mid);
      if (offset < 0) return [source];
      starts.push(afterArrow + offset);
    }
    const parts = [];
    for (let index = 0; index < starts.length; index += 1) {
      const end = index + 1 < starts.length ? starts[index + 1] : source.length;
      const part = source.slice(starts[index], end).trim();
      if (part) parts.push(part);
    }
    return parts.length ? parts : [source];
  }

  function splitCalculation(value) {
    const parts = []; let start = 0; let depth = 0;
    // 先清掉內文 $，避免中途 $ 阻擋相鄰算式拆分
    const source = clean(String(value || '').replace(/\$+/g, ' '));
    for (let i = 0; i < source.length; i += 1) {
      if (source[i] === '{') depth += 1;
      else if (source[i] === '}') depth = Math.max(0, depth - 1);
      else if (!depth && /[,，;；]/.test(source[i])) { parts.push(source.slice(start, i)); start = i + 1; }
    }
    parts.push(source.slice(start));
    return parts.map((part) => part.trim()).filter(Boolean).flatMap((part) => splitAdjacentAssignments(part));
  }

  /** 無標點卻緊接下一條算式時拆開，例如「=3.92g 3.92/56」「≈5.56e-10 [OH-]=」。 */
  function splitAdjacentAssignments(source) {
    const lhs = String.raw`(?:\[[^\]]+\]|\\(?:mathrm|text|ce)\{[^}]+\}|(?:m|n|M|N|C|V|pH|pOH|K))(?:_\{[^}]*\}|_[A-Za-z0-9]+|\([^)]*\))?`;
    const num = String.raw`\d+(?:\.\d+)?(?:e[-+]?\d+)?(?:\s*(?:\\times|[×x＊*])\s*10\s*\^\s*\{?[-+]?\d+\}?)?(?!\d)`;
    const unit = String.raw`(?:\s*(?:g\s*mol(?:\s*\^\s*\{?-?1\}?|-1)|mol|mL|L|M|g|mg|kg|atm|kPa|Pa|s|min|h))?`;
    const op = String.raw`(?:[+\-−×＊*÷=＝]|\\times|\\div|\\dfrac|/)`;
    const opNoEq = String.raw`(?:[+\-−×＊*÷]|\\times|\\div|/)`;
    let text = restoreEatenLatexCommands(String(source || ''));
    text = stripQuantityCommas(text)
      .replace(/＝/g, '=')
      .replace(/\\fallingdotseq|≒|\\approx/g, '≈');
    // 約等鏈拆行：…≒ a ≒ b → 各成一段
    text = text.replace(
      new RegExp(String.raw`(≈\s*(?:\\dfrac\{[^{}]*\}\{[^{}]*\}|${num})${unit}(?:\s*\\times\s*(?:10\s*\^\s*\{[^}]+\}|${num}))*)\s*(?=≈)`, 'g'),
      '$1\u0001'
    );
    // 「=0.002 0.10…」等號結果後緊接下一個數字 → 新行（學生才看得懂）
    text = text.replace(
      new RegExp(String.raw`((?:=|≈)\s*${num}${unit})\s+(?=${num})`, 'g'),
      '$1\u0001'
    );
    text = text.replace(
      new RegExp(String.raw`((?:=|≈)\s*${num})\s*(?=${lhs}\s*[=≈])`, 'g'),
      '$1\u0001'
    );
    text = text.replace(
      new RegExp(String.raw`(${num})\s+(?=${lhs}\s*[=≈])`, 'g'),
      '$1\u0001'
    );
    text = text.replace(
      new RegExp(String.raw`((?:=|≈)\s*${num}${unit})\s*(?=${num}\s*${op})`, 'g'),
      '$1\u0001'
    );
    text = text.replace(
      new RegExp(String.raw`(${num}${unit})\s*(?=${num}\s*${opNoEq}\s*${num}\s*[=＝≈])`, 'g'),
      '$1\u0001'
    );
    text = text.replace(
      new RegExp(String.raw`((?:=|≈)\s*${num}${unit})(?=${num}\s*${op})`, 'g'),
      '$1\u0001'
    );
    text = text.replace(
      new RegExp(String.raw`(${num}${unit})\s*(?=${lhs}\s*[=≈])`, 'g'),
      '$1\u0001'
    );
    // 「≈ 5.56 × 10^{-10} [OH-]=…」數值後接下一個濃度／物種賦值
    text = text.replace(
      new RegExp(String.raw`((?:=|≈)\s*${num}${unit})\s*(?=${lhs}\s*[=≈])`, 'g'),
      '$1\u0001'
    );
    // 「0.0015 mol n_…=」「0.0005mol[」「…10^{-10} [OH-]=」
    text = text.replace(
      new RegExp(String.raw`(${num})\s*(mol|mL|L|M|g)?\s*(?=(?:n\s*[_(]|n_\{|\\ce\{|\[[A-Z]|K_\{?|Kb\b|pOH\b|pH\b))`, 'gi'),
      (_, n, u) => `${n}${u || ''}\u0001`
    );
    return text.split('\u0001').map((part) => part.trim()).filter(Boolean);
  }

  /** 相鄰的算式數學島拆成新行，避免 $a$$b$ 擠在同一段。 */
  function breakAdjacentMathIslands(value) {
    let text = String(value || '');
    for (let pass = 0; pass < 8; pass += 1) {
      const next = text.replace(/\$([^$]+)\$\s*\$([^$]+)\$/g, (whole, left, right) => {
        const calcish = (body) => /[=≈]|\\dfrac|\\times|\\div|\\rightarrow|->/.test(body);
        if (calcish(left) && calcish(right)) return `$${left}$\n$${right}$`;
        if (calcish(left) || calcish(right)) return `$${left}$；$${right}$`;
        return whole;
      });
      if (next === text) break;
      text = next;
    }
    return text;
  }

  /** 行內被拆成 $3$/$4$、$3$÷$4$ 或 $3$\div$4$ 時，強制併回直式分式。 */
  function repairInlineSlashFractions(value) {
    let text = String(value || '');
    const piece = String.raw`(?:\\(?:mathrm|text)\{[^{}]+\}|\d+(?:\.\d+)?(?:e[-+]?\d+)?)`;
    for (let pass = 0; pass < 6; pass += 1) {
      const next = text
        .replace(new RegExp(String.raw`\$?(${piece})\$?\s*(?:\/|÷|\\div)\s*\$?(${piece})\$?`, 'g'), (whole, a, b) => {
          if (/\\dfrac|\\ce|\\rightarrow/.test(whole)) return whole;
          const left = String(a).replace(/^\$|\$$/g, '');
          const right = String(b).replace(/^\$|\$$/g, '');
          if (!left || !right) return whole;
          return `$\\dfrac{${left}}{${right}}$`;
        });
      if (next === text) break;
      text = next;
    }
    return text.replace(/\$\$+/g, '$');
  }

  function protectLatexCommandGroups(source, commandRe, transform) {
    const protectedParts = [];
    const protect = (value) => {
      const key = `\uE400${'x'.repeat(protectedParts.length + 1)}\uE401`;
      protectedParts.push(value);
      return key;
    };
    const group = String.raw`\{(?:[^{}]|\{[^{}]*\})*\}`;
    let body = String(source || '').replace(new RegExp(String.raw`\\(?:${commandRe})${group}(?:${group})?`, 'g'), protect);
    body = transform(body);
    protectedParts.forEach((value, index) => {
      body = body.replace(`\uE400${'x'.repeat(index + 1)}\uE401`, value);
    });
    return body;
  }

  function preferDisplayFractions(source) {
    const units = String.raw`(?:g\s*mol\s*(?:\^\s*\{?\s*-?1\s*\}?|-1)|mol|mL|L|M|g|mg|kg|atm|kPa|Pa|s|min|h|A|C)`;
    const number = String.raw`\d+(?:\.\d+)?(?:e[-+]?\d+)?(?:\s*\\times\s*10\s*\^\s*\{[-+]?\d+\})?(?:\s*${units})?`;
    const variable = String.raw`[A-Za-z](?:_\{[^{}]+\}|_\d+)?`;
    const fraction = String.raw`\\dfrac\{[^{}]*\}\{[^{}]*\}`;
    const chemical = String.raw`\\ce\{[^{}]+\}`;
    const bracketed = String.raw`\[[^\]]+\]`;
    const bracketProduct = String.raw`${bracketed}(?:\s*(?:\\cdot\s*)?${bracketed})+`;
    const operand = String.raw`(?:${fraction}|${chemical}|${bracketed}|${variable}|${number})`;
    const parenthesized = String.raw`\(([^(){}]+)\)`;
    const division = String.raw`(?:/|\\div|÷)`;
    const sideBoundary = String.raw`(?=$|[\s=+\-\\times\\div,，;；:：。)])`;

    let body = protectLatexCommandGroups(source, 'ce|d?frac|text|mathrm|sqrt', (plain) => plain
      .replace(new RegExp(String.raw`(${bracketProduct})\s*${division}\s*(${bracketed})${sideBoundary}`, 'g'), '\\dfrac{$1}{$2}')
      .replace(new RegExp(String.raw`${parenthesized}\s*${division}\s*${parenthesized}`, 'g'), '\\dfrac{$1}{$2}')
      .replace(new RegExp(String.raw`${parenthesized}\s*${division}\s*(${operand})${sideBoundary}`, 'g'), '\\dfrac{$1}{$2}')
      .replace(new RegExp(String.raw`(^|[\s=+\-\\times\\div,(（])(${operand})\s*${division}\s*${parenthesized}`, 'g'), '$1\\dfrac{$2}{$3}')
      .replace(new RegExp(String.raw`(^|[\s=+\-\\times\\div,(（])(${operand})\s*${division}\s*(${operand})${sideBoundary}`, 'g'), '$1\\dfrac{$2}{$3}')
      // 殘留的純數字除式一律轉直式
      .replace(/(\d+(?:\.\d+)?(?:e[-+]?\d+)?)\s*(?:\/|\\div|÷)\s*(\d+(?:\.\d+)?(?:e[-+]?\d+)?)/g, '\\dfrac{$1}{$2}'));
    return body;
  }

  function readBalancedGroup(source, openIndex) {
    if (source[openIndex] !== '{') return null;
    let depth = 0;
    for (let i = openIndex; i < source.length; i += 1) {
      const ch = source[i];
      if (ch === '\\') { i += 1; continue; }
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) return { body: source.slice(openIndex + 1, i), end: i + 1 };
      }
    }
    return null;
  }

  function readDfrac(source, index) {
    if (!source.startsWith('\\dfrac', index)) return null;
    const numerator = readBalancedGroup(source, index + 6);
    if (!numerator) return null;
    const denominator = readBalancedGroup(source, numerator.end);
    if (!denominator) return null;
    return { numerator: numerator.body, denominator: denominator.body, end: denominator.end };
  }

  /** \dfrac{複雜分子}{=} → \sqrt{分子}=（含巢狀分式；舊正則遇巢狀會失敗）。 */
  function repairDenomEqualsAsSqrt(source) {
    let out = '';
    const s = String(source || '');
    for (let i = 0; i < s.length;) {
      const d = readDfrac(s, i);
      if (!d) { out += s[i]; i += 1; continue; }
      const denom = String(d.denominator || '').replace(/\s+/g, '');
      if (denom === '=' || denom === '＝') {
        out += `\\sqrt{${d.numerator}}`;
        i = d.end;
        if (!/^\s*[=＝≈]/.test(s.slice(i)) && !/^\s*\\approx/.test(s.slice(i))) out += '=';
        continue;
      }
      if (denom === '\\approx' || denom === '≈') {
        out += `\\sqrt{${d.numerator}}`;
        i = d.end;
        if (!/^\s*[=＝≈]/.test(s.slice(i)) && !/^\s*\\approx/.test(s.slice(i))) out += '\\approx ';
        continue;
      }
      out += `\\dfrac{${d.numerator}}{${d.denominator}}`;
      i = d.end;
    }
    return out;
  }

  /** 步驟間漏等號：\dfrac{a}{b}\dfrac{c}{d}、\sqrt{a}\sqrt{b} → 補 = */
  function insertMissingStepEquals(source) {
    let s = String(source || '');
    for (let pass = 0; pass < 6; pass += 1) {
      let out = '';
      let i = 0;
      let changed = false;
      while (i < s.length) {
        if (s.startsWith('\\dfrac', i)) {
          const d = readDfrac(s, i);
          if (d) {
            out += `\\dfrac{${d.numerator}}{${d.denominator}}`;
            i = d.end;
            const sp = (s.slice(i).match(/^\s*/) || [''])[0].length;
            if (/^(\\dfrac|\\sqrt)/.test(s.slice(i + sp))) {
              out += '=';
              changed = true;
            }
            continue;
          }
        }
        if (s.startsWith('\\sqrt{', i)) {
          const g = readBalancedGroup(s, i + 5);
          if (g) {
            out += `\\sqrt{${g.body}}`;
            i = g.end;
            const sp = (s.slice(i).match(/^\s*/) || [''])[0].length;
            if (/^(\\dfrac|\\sqrt)/.test(s.slice(i + sp))) {
              out += '=';
              changed = true;
            }
            continue;
          }
        }
        out += s[i];
        i += 1;
      }
      s = out;
      if (!changed) break;
    }
    return s;
  }

  function readLatexOperand(source, index) {
    const dfrac = readDfrac(source, index);
    if (dfrac) return { text: `\\dfrac{${dfrac.numerator}}{${dfrac.denominator}}`, end: dfrac.end };
    const m = source.slice(index).match(/^(?:\[[^\]]+\]|[A-Za-z](?:_\{[^{}]+\}|_\d+)?|\d+(?:\.\d+)?(?:e[-+]?\d+)?(?:\\times10\^\{[-+]?\d+\})?)/i);
    return m ? { text: m[0], end: index + m[0].length } : null;
  }

  function normalizeDisplayFractions(source) {
    let out = '';
    for (let i = 0; i < source.length;) {
      const first = readDfrac(source, i);
      if (!first) { out += source[i]; i += 1; continue; }
      let end = first.end;
      let rendered = `\\dfrac{${first.numerator}}{${first.denominator}}`;
      const slash = String(source || '').slice(end).match(/^\s*(?:\/|\\div|÷)\s*/);
      if (slash) {
        const second = readLatexOperand(source, end + slash[0].length);
        if (second) {
          rendered = `\\dfrac{${rendered}}{${second.text}}`;
          end = second.end;
        }
      }
      const power = source.slice(end).match(/^\s*\^\s*(?:\{([^{}]+)\}|([A-Za-z0-9]+))/);
      if (power) {
        const exponent = power[1] || power[2];
        rendered = `\\left(${rendered}\\right)^{${exponent}}`;
        end += power[0].length;
      }
      out += rendered;
      i = end;
    }
    return out;
  }

  /** 拆掉誤包根號等號鏈的 \dfrac{…}（無分母或括號未閉合）。 */
  function unwrapBogusSqrtDfrac(value) {
    let s = String(value || '');
    for (let guard = 0; guard < 8; guard += 1) {
      const at = s.indexOf('\\dfrac{');
      if (at < 0) break;
      const open = at + 6; // points at '{'
      let depth = 0;
      let close = -1;
      for (let j = open; j < s.length; j += 1) {
        if (s[j] === '{') depth += 1;
        else if (s[j] === '}') {
          depth -= 1;
          if (depth === 0) { close = j; break; }
        }
      }
      if (close < 0) {
        const rest = s.slice(open + 1);
        if (/\\sqrt/.test(rest) && /[=≈]/.test(rest)) {
          s = s.slice(0, at) + rest;
          continue;
        }
        break;
      }
      const inner = s.slice(open + 1, close);
      const hasDenom = /^\s*\{/.test(s.slice(close + 1));
      if (!hasDenom && /\\sqrt/.test(inner) && /[=≈]/.test(inner)) {
        s = s.slice(0, at) + inner + s.slice(close + 1);
        continue;
      }
      // 合法 dfrac：跳過此處繼續找下一個（用佔位避免死循環）
      s = `${s.slice(0, at)}\uE300${s.slice(at + 6)}`;
    }
    return s.replace(/\uE300/g, '\\dfrac');
  }

  /** calculation 薄層：還原被吃的 \\times、直式分式並清除內部 $。 */
  function calculation(value) {
    let body = stripHtmlData(clean(normalizeEquilibriumSymbols(normalizeChemMarkup(restoreEatenLatexCommands(value)))));
    body = normalizeConcentrationNotation(body);
    body = normalizeQuantityNotation(body);
    body = normalizeScientificNotation(body);
    // 剝離內文 $，避免中途 $ 弄斷；外包由 math() 統一加一層
    body = body.replace(/\$+/g, '');
    body = stripQuantityCommas(body);
    body = body
      // 單位先標準化成 KaTeX 直立字與薄空白，避免 214gmol^-1 的 -1
      // 跟在分母基線上或與 mol 黏在一起。
      .replace(/(\d+(?:\.\d+)?)\s*g\s*(?:\/\s*mol|mol)(?:\s*\^\s*\{\s*-\s*1\s*\}|\s*\^\s*-\s*1|\s*-\s*1)/gi, '$1\\,\\mathrm{g\\,mol^{-1}}')
      .replace(/(\d+(?:\.\d+)?)\s*(ppm|ppb|ppt)\b/gi, (_, number, unit) => `${number}\\,\\mathrm{${unit.toLowerCase()}}`)
      .replace(/(\d+(?:\.\d+)?)\s*(mmHg|mmol|mol|mL|mg|kg|atm|kPa|Pa|L|M|g)\b/g, '$1\\,\\mathrm{$2}')
      .replace(/[（]/g, '(').replace(/[）]/g, ')')
      .replace(/[×＊*]/g, '\\times ')
      .replace(/÷/g, '\\div ')
      .replace(/≈/g, '\\approx ')
      .replace(/\ballingdotseq\b/g, '\\approx ')
      .replace(/\\fallingdotseq\b/g, '\\approx ')
      // 根號：√(x)、\sqrt(x)、\sqrt{(x)} → \sqrt{x}
      .replace(/√\s*\(\s*([^()]+)\s*\)/g, '\\sqrt{$1}')
      .replace(/\\sqrt\s*\{\(\s*([^()]+)\s*\)\}/g, '\\sqrt{$1}')
      .replace(/\\sqrt\s*\(\s*([^()]+)\s*\)/g, '\\sqrt{$1}')
      .replace(/(?<![A-Za-z\\])sqrt\s*\(\s*([^()]+)\s*\)/gi, '\\sqrt{$1}')
      .replace(/√\s*\{([^{}]+)\}/g, '\\sqrt{$1}')
      .replace(/\b(log|ln)\s*(?=\()/g, '\\$1')
      .replace(/→/g, '\\rightarrow ')
      .replace(/\\frac\b/g, '\\dfrac')
      .replace(/°\s*([CFK])\s*\^\s*\{?(-?\d+)\}?/g, '^{\\circ}\\mathrm{$1}^{$2}')
      .replace(/°\s*([CFK])\b/g, '^{\\circ}\\mathrm{$1}')
      .replace(/Δ/g, '\\Delta ')
      .replace(/\^\s*\(\s*(\d+[+-])\s*\)/g, '^{$1}')
      .replace(/\^\s*\(\s*([+-])\s*\)/g, '^{$1}')
      .replace(/\^\s*(-?\d+)(?![}\d])/g, '^{$1}')
      .replace(/\\?(log|ln)\s*\(\s*([^()]+)\s*\/\s*([^()]+)\s*\)/g, '\\$1\\left(\\dfrac{$2}{$3}\\right)')
      .replace(/\(\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*\)/g, '\\dfrac{$1}{$2}')
      .replace(/(\d+(?:\.\d+)?\\,\\mathrm\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\})\s*\/\s*\(\s*([^()]*\\mathrm\{[^()]*\}[^()]*)\s*\)/g, '\\dfrac{$1}{$2}')
      .replace(/\(\s*([^()]+)\s*\)\s*\/\s*(\d+(?:\.\d+)?(?:\s*(?:mmHg|mol|mL|L|M|g|mg|kg|atm|kPa|Pa|s|min|h|A|C))?)/gi, '\\dfrac{$1}{$2}')
      .replace(/(\d+(?:\.\d+)?(?:\s*g\s*mol\s*(?:\^\s*\{?\s*-?1\s*\}?|-1)|\s*(?:mmHg|mol|mL|L|M|g|mg|kg|atm|kPa|Pa|s|min|h|A|C))?)\s*\/\s*(\d+(?:\.\d+)?(?:\s*g\s*mol\s*(?:\^\s*\{?\s*-?1\s*\}?|-1)|\s*(?:mmHg|mol|mL|L|M|g|mg|kg|atm|kPa|Pa|s|min|h|A|C))?)/gi, '\\dfrac{$1}{$2}')
      .replace(/\b([tv])_(\d+)\b/g, '$1_{$2}')
      .replace(/\b([tv])(\d+)\b/g, '$1_{$2}')
      .replace(/\b([tv](?:_\{\d+\})?)\s*\/\s*([tv](?:_\{\d+\})?)/g, '\\dfrac{$1}{$2}');
    // AI 常把「根號等號鏈」誤包進 \dfrac（無分母或未閉合）→ 拆掉外殼
    body = unwrapBogusSqrtDfrac(body);
    body = preferDisplayFractions(body);
    // 僅正規化已有 \\ce；裸化學式交給 render
    body = body.replace(/\\ce\{([^{}]+)\}/g, (whole, token) => `\\ce{${normalizeChemToken(token)}}`);
    body = normalizeQuantityNotation(body);
    body = normalizeSpeciesVariableSubscripts(body);
    body = body.replace(/\[([^\]]+)\]/g, (whole, token) => {
      const acid = abstractAcidLatex(token);
      return acid ? `[${acid}]` : (!/\\ce\{/.test(token) && isChemicalToken(token) ? `[\\ce{${normalizeChemToken(token)}}]` : whole);
    });
    body = protectLatexCommandGroups(body, 'ce|d?frac|text|mathrm', (plain) => plain.replace(
      /(^|[^A-Za-z\\])((?:H\d*A|HA)(?:\^?\{?\d*[+\-−⁻]\}?)?|A(?:\^?\{?\d+[+\-−⁻]\}?|[+\-−⁻]))(?=$|[^A-Za-z])/g,
      (whole, prefix, token) => {
        const acid = abstractAcidLatex(token);
        return acid ? prefix + acid : whole;
      }
    ));
    body = preferDisplayFractions(body);
    body = normalizeDisplayFractions(body);
    body = repairDenomEqualsAsSqrt(body);
    body = insertMissingStepEquals(body);
    return body.replace(/[=＝]\s*$/, '').trim();
  }

  function quantitySubscript(symbol, token) {
    const subject = String(token || '').trim().replace(/^\{|\}$/g, '');
    if (!subject) return symbol;
    const acid = abstractAcidLatex(subject);
    if (acid) return `${symbol}_{${acid}}`;
    if (isChemicalToken(subject)) return `${symbol}_{\\ce{${normalizeChemToken(subject)}}}`;
    return `${symbol}_{\\text{${subject}}}`;
  }

  function normalizeQuantityNotation(value) {
    let body = String(value || '');
    // m(物質) 是舊質量寫法；顯示端一律改為 W 下標。
    body = body.replace(/\b([nWV]|m)\s*[（(]\s*([^()（）]+)\s*[）)]/g, (whole, symbol, token) =>
      quantitySubscript(symbol === 'm' ? QUANTITY_NOTATION.mass : symbol, token));
    body = body.replace(/\b([nWV]|m)_\(\s*([^()（）]+)\s*\)/g, (whole, symbol, token) =>
      quantitySubscript(symbol === 'm' ? QUANTITY_NOTATION.mass : symbol, token));
    body = body.replace(/\b([nWV]|m)_\{([^{}]+)\}/g, (whole, symbol, token) =>
      quantitySubscript(symbol === 'm' ? QUANTITY_NOTATION.mass : symbol, token));
    body = body.replace(/\b([nWV]|m)_([A-Za-z][A-Za-z0-9^+\-]*|[\u4e00-\u9fff]+)/g, (whole, symbol, token) =>
      quantitySubscript(symbol === 'm' ? QUANTITY_NOTATION.mass : symbol, token));
    return body;
  }

  function speciesSubscriptBody(value) {
    return String(value || '')
      .replace(/\s+/g, '')
      .replace(/([A-Z][a-z]?)(\d+)/g, '$1_$2');
  }

  function isSpeciesSubscriptCandidate(value) {
    const raw = String(value || '').replace(/\s+/g, '');
    const compact = raw.replace(/_/g, '');
    if (!/\d/.test(compact) && (compact.match(/[A-Z][a-z]?/g) || []).length < 2) return false;
    return isChemicalToken(compact);
  }

  function normalizeSpeciesVariableSubscripts(value) {
    return String(value || '').replace(
      /\b([A-Za-z])_((?:[A-Z][a-z]?(?:_?\d+)*){1,6})(?=$|[^A-Za-z0-9_(])/g,
      (whole, symbol, token) => isSpeciesSubscriptCandidate(token) ? `${symbol}_{${speciesSubscriptBody(token)}}` : whole
    );
  }

  const NOTATION_LABEL_ALLOWLIST = new Set(['a', 'b', 'c', 'w', 'p', 'sp', 'rxn', 'comb', 'form', 'vap', 'fus', 'sol', 'gas', 'liq', 'aq', 'init', 'final', 'avg', 'mix']);

  function notationFieldValue(block) {
    if (!block || typeof block !== 'object') return { key: 'text', value: '' };
    if (typeof block.expression === 'string') return { key: 'expression', value: block.expression };
    return { key: 'text', value: typeof block.text === 'string' ? block.text : '' };
  }

  function notationFingerprint(value) {
    return normalizeScientificNotation(normalizeQuantityNotation(String(value || '')))
      .replace(/_(?:\([^()]*\)|\{[^{}]*\}|[A-Za-z0-9]+)/g, '')
      .replace(/[A-Za-z\u3400-\u9fff\\_\^{}]/g, '')
      .replace(/\s+/g, '');
  }

  function extractNotationFormulas(value) {
    const source = normalizeScientificNotation(String(value || ''));
    return [...new Set((source.match(/\b[A-Z][A-Za-z0-9_()^{}+\-]*/g) || [])
      .filter((token) => isChemicalToken(token)))];
  }

  function auditScientificNotation(document, evidence = '') {
    const source = normalizeScientificNotation(String(evidence || ''));
    const compactEvidence = source.replace(/\s+/g, '');
    const issues = [];
    const blocks = Array.isArray(document?.blocks) ? document.blocks : [];
    const suspiciousLabel = /\b([A-Za-z][A-Za-z0-9]*)_(?:\(([^()]+)\)|\{([^{}]+)\}|([A-Za-z][A-Za-z0-9]*))/g;
    blocks.forEach((block, blockIndex) => {
      if (!['calculation', 'paragraph', 'choice'].includes(block?.type)) return;
      const field = notationFieldValue(block);
      const text = String(field.value || '');
      let match;
      while ((match = suspiciousLabel.exec(text))) {
        const base = match[1];
        const subscript = String(match[2] || match[3] || match[4] || '').replace(/\s+/g, '');
        const full = `${base}_${subscript}`;
        const isQuantity = /^(?:n|W|V|m|M|pK|K)$/.test(base);
        const isChemicalBase = ELEMENTS.has(base) || isChemicalToken(base);
        const isChemicalSubscript = isChemicalToken(subscript.replace(/_/g, ''));
        const knownLabel = NOTATION_LABEL_ALLOWLIST.has(subscript.toLowerCase());
        const evidenceHasLabel = compactEvidence.includes(full.replace(/[{}()]/g, ''));
        if (!isQuantity && !isChemicalSubscript && !evidenceHasLabel && (subscript.toLowerCase() === 'cal' || (isChemicalBase && !knownLabel))) {
          issues.push({ blockIndex, field: field.key, code: 'invented_species_label', value: full, repairable: Boolean(compactEvidence) });
        }
      }
      suspiciousLabel.lastIndex = 0;
      if (/\b[A-Z][A-Za-z0-9_()]*\^\s*\d+[+-](?=\s|$|[),.;:])/.test(text)) {
        issues.push({ blockIndex, field: field.key, code: 'ungrouped_charge', value: text, repairable: true });
      }
    });
    return {
      checked: blocks.length,
      issues,
      repairable: issues.some((issue) => issue.repairable),
      evidence: source
    };
  }

  function applyNotationPatches(document, patches, options = {}) {
    if (!document || !Array.isArray(document.blocks) || !Array.isArray(patches) || !patches.length) {
      return { ok: false, reason: 'empty_patch' };
    }
    const next = JSON.parse(JSON.stringify(document));
    const seen = new Set();
    const evidenceFormulas = new Set(extractNotationFormulas(options.notationEvidence || ''));
    for (const patch of patches) {
      const index = Number(patch?.blockIndex);
      if (!Number.isInteger(index) || index < 0 || index >= next.blocks.length || seen.has(index)) {
        return { ok: false, reason: 'invalid_block_index' };
      }
      seen.add(index);
      const field = notationFieldValue(next.blocks[index]);
      if (typeof patch.text !== 'string' || (patch.field && patch.field !== field.key)) {
        return { ok: false, reason: 'invalid_patch_field' };
      }
      if (notationFingerprint(field.value) !== notationFingerprint(patch.text)) {
        return { ok: false, reason: 'content_changed' };
      }
      const leftSide = String(patch.text).split(/[=≈]/, 1)[0];
      const patchFormulas = extractNotationFormulas(leftSide);
      if (evidenceFormulas.size && patchFormulas.some((formula) => !evidenceFormulas.has(formula))) {
        return { ok: false, reason: 'species_not_in_evidence' };
      }
      next.blocks[index][field.key] = patch.text;
    }
    const normalized = normalizeDocument(next, options);
    const audit = auditScientificNotation(normalized, options.notationEvidence || '');
    if (audit.repairable) return { ok: false, reason: 'notation_still_ambiguous', audit };
    return { ok: true, document: normalized, audit };
  }

  /** 濃度顯示一律使用 [物種]；僅改明確的 C(物種)／c(物種)，不碰碳元素 C。 */
  function normalizeConcentrationNotation(value) {
    return String(value || '')
      .replace(/\b[cC]\s*[（(]\s*([^()（）]+)\s*[）)]/g, (_, token) => `[${String(token || '').trim()}]`)
      .replace(/\b[cC]_\{([^{}]+)\}/g, (_, token) => `[${String(token || '').trim()}]`);
  }

  function answerText(value) {
    const answer = clean(value).toUpperCase();
    return /^[A-Z](?:\s*[,，、]\s*[A-Z])+$/.test(answer)
      ? answer.split(/\s*[,，、]\s*/).join('、')
      : fullwidth(value);
  }

  function normalizeAnswerSource(source) {
    if (!source) return '';
    if (typeof source === 'object') {
      if (source.answer) return String(source.answer).trim();
      if (source.document?.answer) return String(source.document.answer).trim();
    }
    let text = String(source).trim();
    const marked = text.match(/@@ANSWER@@\s*(.+)$/m);
    if (marked) return marked[1].trim();
    if (text.startsWith('{')) {
      try {
        const doc = parse(text);
        if (doc?.answer) return String(doc.answer).trim();
      } catch (_) { /* ignore */ }
    }
    return text;
  }

  function expandLetterRun(text) {
    const stripped = String(text || '')
      .replace(/答案\s*[:：]?/gi, '')
      .replace(/[（(]\s*([A-Za-z])\s*[）)]/g, '$1')
      .replace(/[、,，\s]+/g, '');
    const upper = stripped.replace(/[^A-Za-z]/g, '').toUpperCase();
    if (!upper || !/^[A-Z]+$/.test(upper) || upper.length > 10) return [];
    return [...upper];
  }

  function letterKeySet(source) {
    const text = normalizeAnswerSource(source);
    if (!text) return '';
    const numbered = [...text.matchAll(/(?:^|[\s,，、;；])(?:\d+\s*[.\)、．]\s*)([A-Za-z]+)/g)];
    if (numbered.length) {
      const letters = numbered.flatMap((match) => expandLetterRun(match[1]));
      return [...new Set(letters)].sort().join('');
    }
    return [...new Set(expandLetterRun(text))].sort().join('');
  }

  function normalizeNumericAnswer(text) {
    const match = String(text || '').replace(/\s/g, '').match(/[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?/);
    return match ? match[0] : null;
  }

  /** 比對詳解與參考答案（選項字母或數值）。 */
  function answersMatch(reply, refAnswer) {
    const refText = normalizeAnswerSource(refAnswer);
    if (!refText) return true;
    const gotText = normalizeAnswerSource(reply);
    const refLetters = letterKeySet(refText);
    const gotLetters = letterKeySet(gotText);
    if (refLetters && gotLetters) return refLetters === gotLetters;
    const refNum = normalizeNumericAnswer(refText);
    const gotNum = normalizeNumericAnswer(gotText);
    if (refNum && gotNum) {
      const a = Number(refNum);
      const b = Number(gotNum);
      if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
      return Math.abs(a - b) <= Math.max(1e-9, Math.abs(a) * 1e-4);
    }
    return refText === gotText;
  }

  /** 同一 calculation 含多步等號鏈時標記，供補寫輪拆開。 */
  function auditCrowdedCalculations(documentValue) {
    const issues = [];
    const blocks = Array.isArray(documentValue?.blocks) ? documentValue.blocks : [];
    blocks.forEach((block, blockIndex) => {
      if (block?.type !== 'calculation') return;
      const source = String(block.text || block.expression || '');
      const parts = splitCalculation(source);
      if (parts.length > 1) {
        issues.push(`第 ${blockIndex + 1} 個 calculation 含多步算式，應拆成多個 calculation`);
      }
    });
    return { issues };
  }

  function reactionTable(block, fallbackEquation = '') {
    const encoded = clean(block.text);
    const fields = encoded.split(/[；;]\s*/).map((part) => {
      const match = part.match(/^\s*([^：:]+)\s*[：:]\s*(.+)$/);
      return match ? { label: clean(match[1]), values: clean(match[2]).split(/[｜|]/).map(clean) } : null;
    }).filter(Boolean);
    const sourceSpecies = (Array.isArray(block.species) ? block.species : (fields.find((field) => /^(物種|species)$/i.test(field.label)) || {}).values || [])
      .map(clean).filter(Boolean).slice(0, 8);
    const sourceRows = (Array.isArray(block.rows) ? block.rows : fields.filter((field) => !/^(物種|species)$/i.test(field.label)))
      .filter((row) => row && Array.isArray(row.values)).slice(0, 8);
    if (!sourceSpecies.length || !sourceRows.length) return '';
    const [left = '', right = ''] = clean(fallbackEquation).split(/\s*(?:->|→)\s*/);
    const terms = (side, role) => side.split(/\s+\+\s+/).map((part) => {
      const match = clean(part).replace(/\s*\((?:aq|s|l|g)\)$/i, '').match(/^(\d+(?:\.\d+)?)?\s*(.+)$/);
      return match ? { coefficient: Number(match[1] || 1), species: clean(match[2]), role } : null;
    }).filter(Boolean);
    const reactants = terms(left, 'left');
    const products = terms(right, 'right').filter((term) => !/^H2O$/i.test(term.species));
    const changeRow = sourceRows.find((row) => /^變化/.test(fullwidth(row.label)));
    const changedIndex = changeRow ? changeRow.values.findIndex((value) => /^\s*[-−]\s*\d+(?:\.\d+)?\s*$/.test(clean(value))) : -1;
    const baseChange = changedIndex >= 0 ? Math.abs(Number(clean(changeRow.values[changedIndex]).replace('−', '-'))) : NaN;
    const baseTerm = reactants.find((term) => term.species === sourceSpecies[changedIndex]) || reactants[0];
    const additions = Number.isFinite(baseChange) && baseTerm
      ? products.filter((term) => !sourceSpecies.includes(term.species)).map((term) => ({
        species: term.species,
        amount: String(Number((baseChange * term.coefficient / baseTerm.coefficient).toPrecision(12)))
      })) : [];
    const species = [...sourceSpecies, ...additions.map((item) => item.species)].slice(0, 8);
    const rows = sourceRows.map((row) => ({
      ...row,
      values: [...row.values, ...additions.map((item) => {
        const label = fullwidth(row.label);
        if (/^起始/.test(label)) return '0';
        if (/^變化/.test(label)) return `+${item.amount}`;
        if (/^(結果|平衡)/.test(label)) return item.amount;
        return '—';
      })]
    }));
    const cell = (value) => `\\qquad ${value} \\qquad`;
    const equationTerms = [...reactants, ...products].filter((term) => species.includes(term.species));
    const ordered = equationTerms.length ? equationTerms : species.map((species) => ({ species, coefficient: 1, role: 'left' }));
    const formula = (term) => `${term.coefficient === 1 ? '' : term.coefficient}${chemistry(term.species).replace(/^\$|\$$/g, '')}`;
    const head = ['\\text{}'];
    ordered.forEach((term, index) => {
      if (index) head.push(ordered[index - 1].role === term.role ? '\\text{＋}' : '\\rightarrow');
      head.push(cell(formula(term)));
    });
    const body = rows.map((row) => {
      let label = fullwidth(row.label).replace(/[{}\\]/g, '');
      if (/^(起始|變化)/.test(label)) label = label.replace(/\s*[（(]\s*mol\s*[）)]/i, '');
      const values = ordered.flatMap((term, index) => {
        const value = clean(row.values[species.indexOf(term.species)] || '—');
        const item = cell(/^[—-]+$/.test(value) ? '\\text{—}' : calculation(value));
        return index ? ['\\text{}', item] : [item];
      });
      return [`\\text{${label || '—'}}`, ...values].join(' & ');
    });
    const resultIndex = rows.findIndex((row) => /^(結果|平衡)/.test(fullwidth(row.label)));
    const splitAt = resultIndex > 0 ? resultIndex : Math.max(1, body.length - 1);
    return `$\\begin{array}{l${'c'.repeat(Math.max(1, ordered.length * 2 - 1))}}${head.join(' & ')} \\\\[0.8em] ${body.slice(0, splitAt).join(' \\\\[0.8em] ')} \\\\[0.9em] \\hline \\\\[0.8em] ${body.slice(splitAt).join(' \\\\[0.8em] ')}\\end{array}$`;
  }

  function compile(doc) {
    if (!doc || !Array.isArray(doc.blocks)) return '';
    const lines = [];
    const allowedHeadings = new Set([
      '題意', '已知與目標', '已知條件', '依據與推導', '依據', '推導',
      '解題步驟', '結果', '結論', '選項判斷', '選項分析'
    ]);
    let latestEquation = '';
    let currentSection = '';
    const blocks = doc.blocks;
    blocks.forEach((block, index) => {
      if (!BLOCK_TYPES.includes(block?.type)) return;
      const expression = clean(block.expression);
      if (block.type === 'heading') {
        const heading = fullwidth(block.text).replace(/^[【\[]|[】\]]$/g, '').replace(/[。；]+$/, '');
        if (allowedHeadings.has(heading)) {
          currentSection = heading;
          lines.push(`【${heading}】`);
        }
      } else if (block.type === 'paragraph') {
        const hasReactionTable = blocks.slice(index + 1).some((item) => item?.type === 'reaction_table');
        if (latestEquation && hasReactionTable && /^反應式如下[：:]?$/.test(clean(block.text))) return;
        const source = clean(block.text);
        const isDerivation = currentSection === '依據與推導';
        const paragraph = isDerivation ? source.replace(/^[•·]\s*/, '') : source;
        const rendered = formatNarrative(paragraph);
        if (isDerivation && rendered.length) {
          lines.push(`@@DERIVATION@@${rendered.shift()}`);
          lines.push(...rendered);
        } else {
          lines.push(...rendered);
        }
      } else if (block.type === 'chemical_equation') {
        const hasReactionTable = blocks.slice(index + 1).some((item) => item?.type === 'reaction_table');
        const text = clean(block.expression) && !(hasReactionTable && /^反應式如下[：:]?$/.test(clean(block.text))) ? formatText(block.text) : '';
        if (text) lines.push(text);
        latestEquation = expression || clean(block.text);
        if (latestEquation && !hasReactionTable) {
          splitChemicalEquations(latestEquation).forEach((equation) => {
            const rendered = chemistry(equation);
            if (rendered) lines.push(rendered);
          });
        }
      } else if (block.type === 'calculation') {
        const text = clean(block.expression) ? formatText(block.text) : '';
        if (text) lines.push(text);
        splitCalculation(expression || clean(block.text)).forEach((part) => {
          const raw = String(part || '').trim();
          const onlyNum = stripHtmlData(raw).replace(/\s+/g, '');
          // 略過無等號的孤島數字。
          if (!/[=≈]/.test(onlyNum) && /^\d+(?:\.\d+)?$/.test(onlyNum)) return;
          const rendered = math(calculation(part));
          if (rendered) lines.push(rendered);
        });
      } else if (block.type === 'reaction_table') {
        const table = reactionTable(block, latestEquation);
        if (table) lines.push(table);
        else {
          const text = formatText(block.text);
          if (text) lines.push(text);
        }
      } else if (block.type === 'choice') {
        const choice = normalizeChoice(block);
        if (!choice) return;
        const choiceLines = formatNarrative(choice.text);
        if (choiceLines.length) {
          lines.push(choiceMarker(choice.label, choiceLines[0]));
          lines.push(...choiceLines.slice(1));
        }
      }
    });
    const answer = answerText(doc.answer);
    if (answer) lines.push(`@@ANSWER@@${answer}`);
    return lines.join('\n');
  }

  function prepare(raw, options = {}) {
    try {
      const document = normalizeDocument(parse(raw), options);
      const text = compilePlainDocument(document);
      const notationAudit = auditScientificNotation(document, options.notationEvidence || '');
      return text
        ? { ok: true, text, document, fallback: false, notationAudit }
        : { ok: false, text: String(raw || '').trim(), document: null, fallback: true, reason: 'parse_or_empty' };
    } catch (err) {
      console.warn('SolutionCore.prepare failed', err);
      return {
        ok: false,
        text: String(raw || '').trim(),
        document: null,
        fallback: true,
        reason: String(err && err.message || err || 'compile_error')
      };
    }
  }

  global.SolutionCore = Object.freeze({
    SCHEMA, SYSTEM, SYSTEM_CORE, SYSTEM_CALC, QUANTITY_NOTATION, QUANTITY_NOTATION_PROMPT, buildSystem, buildQuantityNotationPrompt, parse, normalizeDocument, fullwidth, formatText, calculation, normalizeQuantityNotation, normalizeConcentrationNotation,
    compile, prepare, auditRequiredSections, auditCrowdedCalculations, splitCalculation, stripHtmlData,
    isChemicalToken, chemistry, splitChemicalEquations, restoreEatenLatexCommands, restoreEatenLatexInJsonSource, stripQuantityCommas,
    normalizeAnswerSource, letterKeySet, answersMatch, normalizeScientificNotation, auditScientificNotation, applyNotationPatches, notationFingerprint
  });
  global.answersMatch = answersMatch;
  if (typeof module !== 'undefined' && module.exports) module.exports = global.SolutionCore;
})(typeof window !== 'undefined' ? window : globalThis);
