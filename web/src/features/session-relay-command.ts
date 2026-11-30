export function sessionRelayCommand(id: string): string | null {
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) return null
  return `wsl.exe -d Ubuntu --exec bash -lc 'source "$HOME/.config/shell-env.d/wezdeck-env.env" && exec wezdeck session relay ${id}'`
}
