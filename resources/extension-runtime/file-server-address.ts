export type FileServerProtocol = 'webdav' | 'smb';
export type FileServerAddress = {
  url: string; protocol: FileServerProtocol; label: 'WebDAV' | 'SMB';
  host: string; port: number; root: string;
};

/** Pure metadata parsing shared by registration and the system adapter.
 * It never discovers servers, resolves credentials, or contacts the network. */
export function fileServerAddress(input: string): FileServerAddress {
  if (typeof input !== 'string' || input.length > 2048 || /[\\\u0000-\u0020]/.test(input))
    throw new Error('服务器地址无效，请使用编码后的目录地址');
  const url = new URL(input);
  if (!['https:', 'http:', 'smb:'].includes(url.protocol) || !url.hostname
    || url.username || url.password || url.search || url.hash)
    throw new Error('请填写不含账号密码的 WebDAV 或 SMB 地址');
  const segments = url.pathname.split('/').filter(Boolean).map(segment => decodeURIComponent(segment));
  if (segments.some(segment => segment === '.' || segment === '..' || /[\\/\u0000-\u001f]/.test(segment)))
    throw new Error('服务器目录地址无效');
  const smb = url.protocol === 'smb:';
  if (smb && !segments.length) throw new Error('SMB 地址需要包含共享文件夹名称');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  const port = Number(url.port || (smb ? 445 : url.protocol === 'https:' ? 443 : 80));
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('服务器端口无效');
  return { url: url.href, protocol: smb ? 'smb' : 'webdav', label: smb ? 'SMB' : 'WebDAV',
    host: url.hostname.replace(/^\[|\]$/g, ''), port, root: segments.join('/') };
}
