/** Private management paths are masked by the task's /tmp namespace. The view
 * descriptor is consumed by bwrap; it is never handed to extension code. */
export const nativeSourceOwnerRoot = '/tmp/pinory-native-owners';
export function nativeSourceOwnerPath(id: string): string {
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id))throw new Error('Invalid native source owner');
  return '/tmp/pinory-native-owners/'+id;
}
export type NativeSourceBinding = { id: string; revision: number; root: string; access: 'read' | 'edit'; fileName?: string;
  protocol?: {url:string;hostKey?:string;credential?:import('./file-protocol.ts').ProtocolCredential;credentialProvider?:string;credentialGeneration?:number;
    /** Trusted in-process generation guard; never serialized to an extension. */
    assertCurrent?():void} };
/** A real system execution's capability. Core supplies an authorized source;
 * the system adapter holds connections and enforces its native directory view. */
export interface NativeExecutionSources {
  /** Trusted lifecycle callback; never exposed to extension code. */
  onRevoke?: () => Promise<void>;
  mount(source: NativeSourceBinding, signal?: AbortSignal): Promise<string>;
  contains?(id:string,revision:number):boolean;
  request?(source: NativeSourceBinding, input: import('../../../resources/extension-runtime/workspace-contract.ts').WorkspaceFileRequest, signal?:AbortSignal): Promise<unknown>;
  reference(path: string): string | undefined;
}
