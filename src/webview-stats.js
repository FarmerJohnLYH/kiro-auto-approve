'use strict';

// IDs are opaque, already scoped to a window, session and native request by
// the caller. Keep evidence as a set so duplicate notifications and late
// arrivals have the same outcome in any order. Never hold a raw event.
const kinds = new Set([
  'button', 'clicked', 'approved', 'deny', 'tracked', 'timeout', 'unknown',
  'question', 'answered', 'closed', 'failed'
]);

function createLedger(limit = 10000) {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('Invalid ledger limit');
  const requests = new Map();
  let overflow = 0;

  // True only for newly accepted evidence. Once full, keep updating existing
  // requests. Evicting an old request could erase earlier button evidence.
  function record(event) {
    if (!event || typeof event !== 'object') return false;
    const {id,kind} = event;
    if (!kinds.has(kind) || !((typeof id === 'string' && id.length) ||
        Number.isSafeInteger(id))) return false;
    let seen = requests.get(id);
    if (!seen) {
      if (requests.size >= limit) {
        // Dropped events, not distinct requests. Any overflow means incomplete coverage.
        overflow++;
        return false;
      }
      seen = Object.create(null);
      requests.set(id,seen);
    }
    if (seen[kind]) return false;
    seen[kind] = true;
    return true;
  }

  // All counts except overflow are unique requests. Categories overlap.
  // Recompute derived counts on demand so late evidence can correct a prior
  // snapshot. A closed card or failed tool is never proof of a decision.
  function snapshot() {
    const counts = {
      total:requests.size, clickable:0, clicked:0, approved:0, confirmed:0,
      directDenied:0, deniedUnverified:0, deniedWithButton:0,
      questions:0, answered:0, timeouts:0, unknown:0, closed:0, failed:0,
      tracked:0, conflicts:0, unresolved:0, overflow
    };
    for (const e of requests.values()) {
      const clickable = e.button || e.clicked;
      const question = e.question || e.answered;
      const conflict = (e.approved && e.deny) ||
        (question && (clickable || e.approved || e.deny));
      if (clickable) counts.clickable++;
      if (e.clicked) counts.clicked++;
      // An approval without our click could be manual or from another path.
      if (e.approved && !conflict) {
        counts.confirmed++;
        if (e.clicked) counts.approved++;
      }
      if (e.deny) {
        if (clickable) counts.deniedWithButton++;
        else if (e.tracked && !e.unknown && !conflict) counts.directDenied++;
        else counts.deniedUnverified++;
      }
      if (question) counts.questions++;
      // Submitted text, not proof of delivery or a successful follow-up tool.
      if (e.answered) counts.answered++;
      if (e.timeout) counts.timeouts++;
      if (e.unknown) counts.unknown++;
      if (e.closed) counts.closed++;
      if (e.failed) counts.failed++;
      if (e.tracked) counts.tracked++;
      if (conflict) counts.conflicts++;
      // Missing or contradictory decision evidence. A known denial with
      // incomplete button history is counted separately in deniedUnverified.
      if (conflict || !(e.approved || e.deny || e.answered)) counts.unresolved++;
    }
    return counts;
  }

  return {record,snapshot};
}

module.exports = {createLedger};
