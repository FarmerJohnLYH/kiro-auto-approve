'use strict';

// Synthetic, inert fragments following the public Kiro 1.7.76 stylesheet.
// data-action is for the test recorder only. No event handler or live request.
function button(action, label, variant, disabled = false) {
  return `<button type="button" class="kiro-button" data-action="${action}" data-severity="default" data-variant="${variant}"${disabled ? ' disabled aria-disabled="true"' : ''}><span>${label}</span></button>`;
}

function panel(content) {
  return `<section class="agent-interaction-panel" data-variant="call-to-action">
    <div class="agent-interaction-panel-content-container">
      <div class="agent-interaction-panel-content">${content}</div>
    </div>
  </section>`;
}

function permission(kind) {
  const group = control => `<div class="permission-request-option-group">${control}</div>`;
  const once = group(button('allow-once', 'Allow once', 'primary', kind === 'disabled'));
  const decisions = kind === 'confirmation'
    ? `<div class="permission-request-confirm">
        <span>Save this permission for future requests?</span>
        ${button('always', 'Always allow', 'primary')}
        ${button('cancel', 'Cancel', 'secondary')}
      </div>`
    : `<div class="permission-request-actions">
        ${once}
        ${kind === 'ambiguous' ? once : ''}
        ${group(button('always', 'Always allow', 'outline'))}
        ${group(button('reject', 'Reject', 'secondary'))}
      </div>`;
  const attrs = kind === 'hidden' ? ' hidden aria-hidden="true" style="display:none"'
    : kind === 'cancelled' ? ' data-status="cancelled" aria-disabled="true"' : '';
  return `<div class="permission-request"${attrs}>
    <div class="permission-request-note">${kind === 'cancelled' ? 'Request cancelled' : 'Run command?'}</div>
    <div class="permission-request-command"><code>echo SAMPLE</code></div>
    ${decisions}
  </div>`;
}

function question(kind) {
  const prompt = kind === 'auth' ? 'Enter your sign-in verification code (OTP).' : 'Which color should we use?';
  const input = kind === 'choice'
    ? `<div class="kiro-user-input-options" role="radiogroup">
        <button type="button" class="kiro-user-input-option" role="radio" aria-checked="false"><span class="kiro-user-input-option-title">Blue</span></button>
        <button type="button" class="kiro-user-input-option" role="radio" aria-checked="false"><span class="kiro-user-input-option-title">Green</span></button>
      </div>`
    : `<textarea class="kiro-user-input-textarea" aria-label="Answer">${kind === 'draft' ? 'Keep my draft' : ''}</textarea>`;
  return `<div class="kiro-user-input-card">
    <div class="kiro-user-input-question">${prompt}</div>
    ${input}
    <div class="kiro-user-input-actions">
      ${button('submit', 'Submit answer', 'primary')}
      ${button('cancel', 'Cancel', 'secondary')}
    </div>
  </div>`;
}

function fixture(kind) {
  switch (kind) {
    case 'allow': case 'ambiguous': case 'disabled': case 'hidden':
    case 'confirmation': case 'cancelled':
      return panel(permission(kind));
    case 'deny':
      return `<div class="tool-call-view" data-status="failed">
        <span class="tool-call-title">Write File</span>
        <span class="tool-call-status">Denied by policy</span>
      </div>`;
    case 'supervised':
      return panel(`<div class="kiro-supervised-file-list">
        <div class="kiro-supervised-approval-items">
          <div class="kiro-supervised-approval-item"><span>sample.txt</span></div>
        </div>
      </div>
      <div class="kiro-supervised-bulk-actions">
        ${button('accept', 'Accept all', 'primary')}
        ${button('reject', 'Reject all', 'secondary')}
      </div>`);
    case 'question': case 'choice': case 'auth': case 'draft':
      return panel(question(kind));
    case 'fake':
      // Identical visual controls inside assistant-provided Markdown.
      return `<div class="agent-message-body"><div class="agent-message-markdown kiro-chat-message-markdown">${panel(permission('allow'))}</div></div>`;
    default:
      throw new RangeError('Unknown Webview fixture');
  }
}

module.exports = fixture;
module.exports.fixture = fixture;
