// The image flow on the architecture page (see flows.ts for the rules):
// images go to the host compressed by the browser, come back as original bytes,
// and the page makes its own thumbnails — the host never decodes an image.
import type { Diagram } from './model'
import { DEVICE, WSL } from './lanes'

export const imageFlow: Diagram = {
  id: 'images',
  title: { zh: '图片的来回', en: 'Images, both ways' },
  summary: {
    zh: '图片在 8 MB 以内原样上传，回看时主机只发原图字节，缩略图由页面自己生成；主机不解码任何图片。',
    en: 'Images up to 8 MB are uploaded as picked; to show them the host sends only the original bytes and the page makes its own thumbnails. The host never decodes an image.',
  },
  numbered: true,
  lanes: [DEVICE, WSL],
  cards: [
    {
      id: 'pick',
      lane: 'device',
      row: 0,
      title: { zh: '选图或粘贴', en: 'Pick or paste' },
      sub: { zh: '8 MB 以内发原图', en: 'Sent as picked up to 8 MB' },
      body: {
        zh: 'PNG、JPEG、WebP 在 8 MB 以内原样发送，长截图里的小字才看得清。照片只去掉位置等附加信息，画面不重新压缩，存成旋转的才重画；超出上限或其他格式缩到长边 1600 px 的 JPEG。',
        en: 'PNG, JPEG and WebP up to 8 MB go as picked, so small text in a long screenshot stays readable. A photo loses only its metadata, such as its location; one stored rotated is redrawn; larger images and other formats become a 1600 px JPEG.',
      },
      impl: {
        zh: 'web/src/lib/upload.ts（prepareImage）。',
        en: 'web/src/lib/upload.ts (prepareImage).',
      },
    },
    {
      id: 'upload',
      lane: 'device',
      row: 1,
      title: { zh: '分块上传', en: 'Upload in chunks' },
      sub: {
        zh: '和发消息同一条写入路径，每个文件 ≤ 8 MB',
        en: 'The message write path, ≤ 8 MB a file',
      },
      body: {
        zh: '和发消息一样走写入路径：远程设备逐块签名，本机浏览器经本机入口、不签名。按块发送，适配 DataChannel 单条消息的大小上限。',
        en: 'The same write path as a message: a remote device signs each chunk, the host browser goes through the local entry unsigned. Sent in chunks to fit a DataChannel message.',
      },
      impl: {
        zh: 'upload 写入 → remote_upload.go uploadChunk。',
        en: 'upload write → remote_upload.go uploadChunk.',
      },
    },
    {
      id: 'store',
      lane: 'wsl',
      row: 1,
      title: { zh: '存在主机上', en: 'Kept on the host' },
      sub: { zh: '保留 30 天', en: 'Kept 30 days' },
      body: {
        zh: '最后一块到达后写成 img-* 文件，30 天后清理。',
        en: 'The last chunk writes an img-* file; files older than 30 days are pruned.',
      },
      impl: {
        zh: '~/.local/state/wezdeck/remote-uploads。',
        en: '~/.local/state/wezdeck/remote-uploads.',
      },
    },
    {
      id: 'note',
      lane: 'wsl',
      row: 2,
      title: { zh: '随消息交给 Agent', en: 'Handed to the agent' },
      sub: { zh: '附上文件路径', en: 'With the file path' },
      body: {
        zh: '发送时消息末尾加一段「[网页附件]」和编号的文件路径（图片1、图片2…，正文里的 [图片N] 对应它们），Agent 自己去读这个文件。',
        en: 'The message gets a “[网页附件]” block with numbered file paths (图片1, 图片2 … matching [图片N] in the text), and the agent reads the file itself.',
      },
      impl: {
        zh: 'remote_upload.go attachmentNote。',
        en: 'remote_upload.go attachmentNote.',
      },
    },
    {
      id: 'ask',
      lane: 'device',
      row: 3,
      title: { zh: '回看时取原图', en: 'Fetch the original to show it' },
      sub: { zh: '48 KB 一块', en: '48 KB at a time' },
      body: {
        zh: '对话里的附件和转录里的截图（粘贴的图片、工具读到的图片）都按块取回原图；工具里的图片只在展开时才取。',
        en: 'Attachments and transcript images (pasted at the desk, read by a tool) come back as the original in chunks; tool images only once the call is opened.',
      },
      impl: {
        zh: 'upload.get {name, offset}、session.image {id, ref, offset}；lib/upload-image.ts。',
        en: 'upload.get {name, offset}, session.image {id, ref, offset}; lib/upload-image.ts.',
      },
    },
    {
      id: 'bytes',
      lane: 'wsl',
      row: 3,
      title: { zh: '只发字节', en: 'Bytes only' },
      sub: { zh: '主机不解码图片', en: 'The host decodes nothing' },
      body: {
        zh: '主机只读文件、切块发送。解码交给浏览器：既能显示 webp，也不会因为一张声明超大尺寸的图片把主机内存撑爆。',
        en: 'The host reads the file and sends it in chunks. Decoding is the browser’s: it shows webp, and an image that declares a huge size cannot exhaust the host’s memory.',
      },
      impl: {
        zh: 'remote_upload_get.go serveImage。',
        en: 'remote_upload_get.go serveImage.',
      },
    },
    {
      id: 'thumb',
      lane: 'device',
      row: 4,
      title: { zh: '页面生成缩略图', en: 'The page makes the thumbnail' },
      sub: {
        zh: '长边 720 px，存进本地缓存',
        en: '720 px, kept in the local cache',
      },
      body: {
        zh: '浏览器解码原图，缩成小 JPEG 显示在对话里，并存进本地缓存，下次打开不用再取。',
        en: 'The browser decodes the original, scales it to a small JPEG for the conversation and caches it, so the next visit needs no fetch.',
      },
      impl: {
        zh: 'createImageBitmap + canvas（makeThumb）；持久化查询缓存。',
        en: 'createImageBitmap + canvas (makeThumb); the persisted query cache.',
      },
    },
    {
      id: 'view',
      lane: 'device',
      row: 5,
      title: { zh: '点开看原图', en: 'Tap for the original' },
      sub: { zh: '直接复用已取回的原图', en: 'Reuses the fetched original' },
      body: {
        zh: '查看器先用缩略图占位，原图本页已经取过，直接显示；可切换实际大小、左右翻看。',
        en: 'The viewer shows the thumbnail first; the original is already on the page and appears at once, with actual size and paging.',
      },
      impl: {
        zh: 'features/image-viewer.tsx。',
        en: 'features/image-viewer.tsx.',
      },
    },
  ],
  links: [
    { from: 'pick', to: 'upload' },
    {
      from: 'upload',
      to: 'store',
      label: { zh: '写入', en: 'write' },
    },
    { from: 'store', to: 'note' },
    { from: 'ask', to: 'bytes', kind: 'data' },
    { from: 'bytes', to: 'thumb', kind: 'data' },
    { from: 'thumb', to: 'view' },
  ],
}
