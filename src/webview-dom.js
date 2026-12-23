'use strict';

// A frame-local closure. It has no host API, credentials, network or filesystem.
// Only opaque counters and event types leave the document. Keep self-contained
// for both the desktop driver and the isolated Webview regression suite.
function createInspector() {
  const nodes = new WeakMap(), byRequest = new Map(), active = new Map();
  let next = 0, last = 0, observer, expires;
  // Record short-lived prompts even between scans. The observer only marks
  // ambiguous periods. It never chooses, submits or persists content.
  const observed = new WeakSet();
  let gap=false;
  const approvalUI='.permission-request,.kiro-supervised-bulk-actions,[data-pending-approval=true]';
  function changes(records) {
    for (const change of records) {
      if (change.attributeName==='data-pending-approval') gap=true;
      for (const n of change.addedNodes) {
        if (n.nodeType===1 && (n.matches(approvalUI) || n.querySelector(approvalUI))) gap=true;
      }
    }
  }
  const exclude = 'pre,code,a,form,[contenteditable=true],.agent-message-markdown,.kiro-chat-message-markdown,.agent-message-body,.tool-result,.tool-output,.markdown-body,[data-history=true],[role=dialog]';
  const blocked = '[disabled],[inert],[aria-hidden=true],[aria-disabled=true],[hidden],[data-status=cancelled],[data-status=expired],[data-status=closed],[data-status=completed]';
  const auth = /\b(?:auth(?:enticate|orize|orization|entication)?|login|log in|sign[ -]?in|password|passcode|secret|credential|otp|mfa|2fa|verification code|access token|api key|human.only|manual (?:approval|confirmation) only|requires? human|administrator privileges|workspace trust)\b|登录|验证[码身]|密码|密钥|令牌|人工确认|仅限本人|管理员权限|工作区信任/i;
  const one = (el, query) => {
    const matches = el.querySelectorAll(query);
    return matches.length === 1 ? matches[0] : null;
  };
  function visible(el) {
    if (!el?.isConnected || el.closest(blocked) || !el.getClientRects().length) return false;
    if (el.checkVisibility && !el.checkVisibility({opacityProperty:true,visibilityProperty:true})) return false;
    const css = getComputedStyle(el);
    return css.visibility === 'visible' && css.pointerEvents !== 'none' && css.opacity !== '0';
  }
  function entry(el) {
    const req = el.closest('[data-request-id],[data-tool-call-id]');
    const key = req?.dataset.requestId || req?.dataset.toolCallId;
    let row = key ? byRequest.get(key) : nodes.get(el);
    if (!row) {
      row = {id:++next, seen:new Set(), started:performance.now()};
      if (key && byRequest.size < 10000) byRequest.set(key,row);
      nodes.set(el,row);
    }
    return row;
  }
  const label = el => (el?.textContent || '').trim().replace(/\s+/g,' ');
  const affirmative = /^(?:(?:allow|approve|accept|run|execute|proceed|continue|yes)(?: (?:once|this time|command|this command|now))?|允许(?:一次|本次)?|本次允许|仅此一次|批准(?:一次|本次)?|同意|执行|运行|继续)$/i;
  const negative = /^(?:reject|deny|cancel|decline|no|don't allow|拒绝|不允许|取消)(?: once|本次|一次)?$/i;
  const questionReply = '自行决定';
  return function scan({approve=false,answer=false}={}) {
    const now = performance.now(), events = [], current = new Map();
    const emit = (row,kind) => {
      if (!row.seen.has(kind)) { row.seen.add(kind); events.push({id:row.id,kind}); }
    };
    if (!observer) {
      observer = new MutationObserver(changes);
      observer.observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['data-pending-approval']});
    }
    clearTimeout(expires);
    expires=setTimeout(()=>{observer.disconnect(); observer=null; gap=true;},3000);
    const uncertain=gap || document.hidden || !!document.querySelector(approvalUI) || (last && now-last>2000);
    gap=false;
    // Native terminal signals only. No substring matches on agent output.
    // An already-rendered denial has no button history and stays unverified.
    for (const tool of document.querySelectorAll('.tool-call-view')) {
      if (tool.closest(exclude)) continue;
      const state = tool.dataset.status;
      const pending = tool.dataset.pendingApproval === 'true';
      const first = !observed.has(tool);
      observed.add(tool);
      const live = tool.querySelector('.agent-icon-pending,.agent-icon-inProgress');
      const denied = tool.querySelector('.policy-denial .policy-denial-blocked,.safety-denial .safety-denial-blocked') ||
        (state === 'failed' && /^(?:Denied by policy|策略拒绝)$/i.test(label(one(tool,':scope > .tool-call-status'))));
      if (!denied && !pending && !live && !['running','started','approved','timeout','timed-out'].includes(state)) continue;
      const row = entry(tool);
      if (pending) row.pending = true;
      if (!denied && (live || state === 'running' || state === 'started')) {
        // Released builds can omit request IDs. For these, only a new native
        // pending node that survives to a denial provides continuous history.
        if (last && !row.pending && !row.seen.has('deny') &&
          (tool.dataset.toolCallId || (live && first && live.matches('.agent-icon-pending')))) emit(row,'tracked');
        current.set(row.id,row);
      }
      if (uncertain || row.pending || !visible(tool)) emit(row,'unknown');
      if (denied) emit(row,'deny');
      if (state === 'approved' && !denied) emit(row,'approved');
      if (state === 'timeout' || state === 'timed-out') emit(row,'timeout');
    }
    if (uncertain) for (const row of active.values()) if (row.seen.has('tracked')) emit(row,'unknown');
    const scope = '.agent-interaction-panel .agent-interaction-panel-content-container > .agent-interaction-panel-content';
    for (const panel of document.querySelectorAll(scope)) {
      if (panel.closest(exclude) || !visible(panel)) continue;
      const card = one(panel,':scope > .permission-request,:scope > .kiro-supervised-bulk-actions,:scope > .kiro-user-input-card');
      if (!card || !visible(card) || card.querySelector('.permission-request-confirm')) continue;
      const row = entry(card);
      current.set(row.id,row);
      if (row.done || row.seen.has('deny') || row.seen.has('approved') || row.seen.has('timeout')) continue;
      if (now-row.started > 90000) { emit(row,'timeout'); continue; }
      const header = panel.parentElement.querySelector('.agent-interaction-panel-header');
      const sensitive = auth.test(label(header)) || [...card.querySelectorAll(':scope > .permission-request-note')].some(n=>auth.test(label(n)));
      if (card.matches('.kiro-user-input-card')) {
        emit(row,'question');
        const prompt = one(card,':scope > .kiro-user-input-question');
        const field = one(card,':scope > textarea.kiro-user-input-textarea');
        const submit = one(card,':scope > .kiro-user-input-actions > button.kiro-button[data-variant=primary]');
        const cancel = one(card,':scope > .kiro-user-input-actions > button.kiro-button[data-variant=secondary]');
        if (!answer || !field || !visible(field) || field.readOnly || !visible(cancel) ||
            !/^(?:submit answer|提交回答|提交答案)$/i.test(label(submit)) ||
            !/^(?:cancel|取消)$/i.test(label(cancel)) || !label(prompt) || sensitive ||
            auth.test(label(prompt)) || card.querySelector('.kiro-user-input-options')) {
          if (row.filled) row.done = true;
          continue;
        }
        if (!row.filled) {
          if (field.value !== '') { row.done = true; continue; }
          row.filled = field;
          row.prompt = prompt;
          row.originalPrompt = label(prompt);
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,questionReply);
          field.dispatchEvent(new Event('input',{bubbles:true}));
          continue; // Re-read both settings and the re-rendered submit button.
        }
        if (row.filled !== field || row.prompt !== prompt || row.originalPrompt !== label(prompt) || field.value !== questionReply) { row.done = true; continue; }
        if (visible(submit)) { row.done = true; submit.click(); emit(row,'answered'); }
        continue;
      }
      let yes, no, valid;
      if (card.matches('.permission-request')) {
        const buttons = ':scope > .permission-request-actions > .permission-request-option-group > button.kiro-button';
        yes = one(card,buttons+'[data-variant=primary]');
        no = one(card,buttons+'[data-variant=secondary]');
        valid = affirmative.test(label(yes)) && negative.test(label(no));
      } else {
        if (!one(panel,':scope > .kiro-supervised-file-list')) continue;
        yes = one(card,':scope > button.kiro-button:is([data-severity=positive],[data-variant=primary])');
        no = one(card,':scope > button.kiro-button:is([data-severity=negative],[data-variant=secondary])');
        valid = /^(?:accept(?: all| remaining)?|接受(?:全部|剩余)?|全部接受)$/i.test(label(yes)) &&
          /^(?:reject(?: all| remaining)?|拒绝(?:全部|剩余)?|全部拒绝)$/i.test(label(no));
      }
      if (!visible(yes) || !visible(no)) { emit(row,'unknown'); continue; }
      emit(row,'button');
      if (!valid || sensitive) { emit(row,'unknown'); continue; }
      if (approve && yes.isConnected && card.contains(yes)) {
        row.done = true;
        yes.click();
        emit(row,'clicked');
      }
    }
    for (const [id,row] of active) {
      if (!current.has(id)) {
        if (row.seen.has('tracked') && !row.seen.has('deny') && !row.seen.has('approved')) emit(row,'unknown');
        emit(row,'closed');
        active.delete(id);
      }
    }
    for (const [id,row] of current) active.set(id,row);
    last = now;
    return events;
  };
}
module.exports = {createInspector};
