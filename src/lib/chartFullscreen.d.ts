export const FULLSCREEN_HISTORY_KEY: string;

export function makeFullscreenToken(): string;
export function pushFullscreenHistory(history: History, token: string): void;
export function isFullscreenHistoryState(state: unknown, token?: string | null): boolean;
export function removeFullscreenHistory(history: History, token: string | null | undefined): boolean;

export function getFullscreenElement(doc: Document): Element | null;
export function canUseNativeFullscreen(element: HTMLElement, doc: Document): boolean;
export function requestNativeFullscreen(element: HTMLElement): Promise<boolean>;
export function exitNativeFullscreen(doc: Document): Promise<boolean>;
export function shouldCloseFullscreenOnEscape(event: KeyboardEvent): boolean;
