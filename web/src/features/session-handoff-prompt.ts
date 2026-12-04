// The first message of a session the creation page just handed off. The
// agent writes its transcript a moment after the pane starts, so the session
// page can open on an empty transcript; it shows this message in the same
// place the creation page did (instead of the empty-session card) until the
// transcript has one. Page memory only: a reload shows the real transcript.
const prompts = new Map<string, string>()

export function rememberHandoffPrompt(id: string, prompt: string) {
  if (id && prompt.trim()) prompts.set(id, prompt)
}

export function handoffPrompt(id: string) {
  return prompts.get(id) ?? ''
}

export function forgetHandoffPrompt(id: string) {
  prompts.delete(id)
}
