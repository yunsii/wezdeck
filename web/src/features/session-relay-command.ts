const safe = /^[A-Za-z0-9_.:-]{1,128}$/

/**
 * PowerShell command that reopens a session from Windows: attach its live
 * pane, or relay to a new Agent when the pane is gone (docs/cli.md).
 * `distro` is the host's WSL distro (detail `wsl_distro`); without it the
 * command uses WSL's default distro instead of guessing a name.
 */
export function sessionRelayCommand(
  id: string,
  distro?: string,
): string | null {
  if (!safe.test(id)) return null
  const target = distro && safe.test(distro) ? ` -d ${distro}` : ''
  return `wsl.exe${target} --exec bash -lc 'source "$HOME/.config/shell-env.d/wezdeck-env.env" && exec wezdeck session relay ${id}'`
}
