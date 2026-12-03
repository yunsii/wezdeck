import type { CapabilityGroup } from './capabilities'

const c = (name: string, zh: string, en: string) => ({
  name,
  what: { zh, en },
})

export const relayOtherCapabilities: CapabilityGroup = {
  id: 'relay-other',
  title: { zh: 'relay：设备与诊断', en: 'relay: devices and diagnostics' },
  summary: {
    zh: '只经远程链接可用；本机浏览器的对应能力在 bridge 清单里。除设备登记、报到与诊断上报外都要求已批准设备。',
    en: 'Over the remote link only; the host browser’s counterparts are in the bridge list. All but device register, hello and diagnostics submit need an approved device.',
  },
  source: 'native/wezdeck-host/relay.go (dispatchRPC)',
  items: [
    c(
      'device.register',
      '登记这台设备的公钥，等主机批准',
      'Register this device’s public key for approval on the host',
    ),
    c(
      'usage',
      '今天的 Cloudflare 用量：主机代为向 Worker 查询，只答复已获批的设备',
      'Today’s Cloudflare usage: the host asks the Worker for it, and answers approved devices only',
    ),
    c(
      'device.hello',
      '每条连接用设备密钥签名报到，之后才能读取',
      'Sign in on each connection with the device key before any read',
    ),
    c(
      'diag.submit',
      '把客户端的连接诊断交给主机记录',
      'Hand the client’s link diagnostics to the host log',
    ),
    c(
      'write.status',
      '按操作编号查询本设备写入是否完成，供断线后确认结果',
      'Check this device’s write result by operation ID after a lost reply',
    ),
    c(
      'disk.reclaim.status',
      '磁盘回收的上次结果与当前磁盘采样；本设备发起的任务另带进度',
      'The last disk reclaim result and the current disk sample, plus progress when this device started the job',
    ),
    c(
      '<工单命令>',
      '其余动作交给工单读取：health / list / show / events / run / prompt / transcript / metrics / graph',
      'Anything else goes to the ticket reads: health / list / show / events / run / prompt / transcript / metrics / graph',
    ),
  ],
}
