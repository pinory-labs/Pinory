export function verificationBrowserExecutable(env?: NodeJS.ProcessEnv): string | undefined;
export function verificationBrowserLaunchOptions(viewport: { width: number; height: number }, env?: NodeJS.ProcessEnv): import("playwright").LaunchOptions;
export function resizeVerificationWindow(page: import("playwright").Page, viewport: { width: number; height: number }): Promise<void>;
export function verificationTemp(): string;
export function verificationReport(...parts: string[]): string;
export function isolatedEnvironment(directory: string, env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
export function grantProjectManagementScope(origin: string, request?: typeof fetch): Promise<string>;
