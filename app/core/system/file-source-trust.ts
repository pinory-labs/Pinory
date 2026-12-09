import type { FileServerAddress } from '../../../resources/extension-runtime/file-server-address.ts';

/** Only accept a raw OpenSSH public key, never a known_hosts pattern, list, or
 * reference to a file. The system constructs the exact host and port itself. */
export function fileSourceHostKey(address: FileServerAddress, value: unknown): string | undefined {
  if (address.protocol !== 'sftp') {
    if (value !== undefined) throw new Error('此协议不使用 SSH 主机公钥');
    return undefined;
  }
  const invalid = () => new Error('请填写从服务器管理员处确认的 SSH 主机公钥');
  if (typeof value !== 'string' || value.length > 8192 || /[\0\r\n]/.test(value)) throw invalid();
  const [type, encoded] = value.trim().split(/[ \t]+/);
  if (!/^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521))$/.test(type ?? '')
    || !encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw invalid();
  const binary = Buffer.from(encoded, 'base64');
  if (binary.toString('base64') !== encoded || binary.length < 5) throw invalid();
  const size = binary.readUInt32BE();
  if (size !== type!.length || binary.length <= 4 + size || binary.toString('ascii', 4, 4 + size) !== type) throw invalid();
  return `${type} ${encoded}`;
}

export function knownHostLine(address: FileServerAddress, key: string) {
  const host = address.port === 22 ? address.host : `[${address.host}]:${address.port}`;
  return `${host} ${fileSourceHostKey(address, key)}\n`;
}
