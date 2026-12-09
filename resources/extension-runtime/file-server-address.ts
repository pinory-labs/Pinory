export type FileServerProtocol = 'webdav' | 'smb' | 'sftp';
export type FileServerAddress = {
  url: string; protocol: FileServerProtocol; label: 'WebDAV' | 'SMB' | 'SFTP';
  host: string; port: number; root: string;
};

/** Pure metadata parsing shared by registration and the system adapter.
 * It never discovers servers, resolves credentials, or contacts the network. */
export function fileServerAddress(input: string): FileServerAddress {
  if (typeof input !== 'string' || input.length > 2048 || /[\\\u0000-\u0020]/.test(input))
    throw new Error('服务器地址无效，请使用编码后的目录地址');
  const url = new URL(input);
  if (!['https:', 'http:', 'smb:', 'sftp:'].includes(url.protocol) || !url.hostname
    || url.username || url.password || url.search || url.hash)
    throw new Error('请填写不含账号密码的 WebDAV、SMB 或 SFTP 地址');
  const segments = url.pathname.split('/').filter(Boolean).map(segment => decodeURIComponent(segment));
  if (segments.some(segment => segment === '.' || segment === '..' || /[\\/\u0000-\u001f]/.test(segment)))
    throw new Error('服务器目录地址无效');
  const smb = url.protocol === 'smb:';
  const sftp = url.protocol === 'sftp:';
  if (smb && !segments.length) throw new Error('SMB 地址需要包含共享文件夹名称');
  if (sftp && segments.length) throw new Error('SFTP 地址请填写服务器根目录，并在服务器端限制专用账号可访问的目录');
  if (sftp && !/^[A-Za-z0-9.:[\]-]+$/.test(url.hostname)) throw new Error('SFTP 主机名无效');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  const port = Number(url.port || (smb ? 445 : sftp ? 22 : url.protocol === 'https:' ? 443 : 80));
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('服务器端口无效');
  if (sftp) {
    url.hostname = url.hostname.toLowerCase();
    if (port === 22) url.port = '';
  }
  return { url: url.href, protocol: smb ? 'smb' : sftp ? 'sftp' : 'webdav', label: smb ? 'SMB' : sftp ? 'SFTP' : 'WebDAV',
    host: url.hostname.replace(/^\[|\]$/g, ''), port, root: segments.join('/') };
}
