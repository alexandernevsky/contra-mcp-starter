// One decision about what counts as a read, used by the SDK and the CLI.

// Reviewed reads the SDK allows without any opt-in.
export const READ_TOOLS = new Set(['whoami', 'list_services', 'list_portfolio_projects']);

const READ_NAME = /^(get|list|search|resolve)_[a-z0-9_]+$/;

export function isReadName(name) {
  return typeof name === 'string' && toolStep(name) === 'other' && (READ_TOOLS.has(name) || READ_NAME.test(name));
}

// 'prepare' | 'confirm' | 'other', from the name alone.
export function toolStep(name) { return /_(prepare|confirm)$/.exec(name)?.[1] ?? 'other'; }

// A read needs both signals: Contra's annotation and a read-style name. A wrong
// annotation on something like bookmark_job is then not enough to run it.
export function toolKind({ name, annotations }) {
  const step = toolStep(name);
  if (step !== 'other') return step;
  if (annotations?.readOnlyHint !== true || annotations.destructiveHint === true) return 'other';
  return isReadName(name) ? 'read' : 'other';
}
