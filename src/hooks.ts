import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import {
  canUseNativeFullscreen,
  exitNativeFullscreen,
  getFullscreenElement,
  isFullscreenHistoryState,
  makeFullscreenToken,
  pushFullscreenHistory,
  removeFullscreenHistory,
  requestNativeFullscreen,
  shouldCloseFullscreenOnEscape,
} from './lib/chartFullscreen';

export function useBodyLock(locked: boolean) {
  useEffect(() => {
    if (!locked) return undefined;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [locked]);
}

export function useEscape(handler: () => void, active = true) {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  useEffect(() => {
    if (!active) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') handlerRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active]);
}

interface ScrollLockState {
  scrollY: number;
  overflow: string;
  position: string;
  top: string;
  left: string;
  right: string;
  width: string;
  hadPageLockClass: boolean;
}

const PAGE_LOCK_CLASS = 'mp-chart-fullscreen-open';

function lockPageScroll(): ScrollLockState {
  const scrollY = window.scrollY || window.pageYOffset || 0;
  const body = document.body;
  const previous: ScrollLockState = {
    scrollY,
    overflow: body.style.overflow,
    position: body.style.position,
    top: body.style.top,
    left: body.style.left,
    right: body.style.right,
    width: body.style.width,
    hadPageLockClass: body.classList.contains(PAGE_LOCK_CLASS),
  };
  body.classList.add(PAGE_LOCK_CLASS);
  body.style.overflow = 'hidden';
  body.style.position = 'fixed';
  body.style.top = `-${scrollY}px`;
  body.style.left = '0';
  body.style.right = '0';
  body.style.width = '100%';
  return previous;
}

function restorePageScroll(lock: ScrollLockState) {
  const body = document.body;
  body.classList.toggle(PAGE_LOCK_CLASS, lock.hadPageLockClass);
  body.style.overflow = lock.overflow;
  body.style.position = lock.position;
  body.style.top = lock.top;
  body.style.left = lock.left;
  body.style.right = lock.right;
  body.style.width = lock.width;
  const html = document.documentElement;
  const previousBehavior = html.style.scrollBehavior;
  html.style.scrollBehavior = 'auto';
  window.scrollTo(0, lock.scrollY);
  html.style.scrollBehavior = previousBehavior;
}

// Fullscreen chart state for both chart types. The chart section itself becomes the fullscreen
// element: native Fullscreen API where it works, otherwise a fixed CSS overlay (iPhone Safari).
// A history entry lets the phone back gesture close fullscreen, and Escape closes it on desktop.
export function useChartFullscreen<T extends HTMLElement = HTMLDivElement>(): {
  ref: RefObject<T>;
  active: boolean;
  enter: () => void;
  exit: () => void;
} {
  const ref = useRef<T | null>(null);
  const [active, setActive] = useState(false);
  const activeRef = useRef(false);
  const tokenRef = useRef<string | null>(null);
  const nativeRef = useRef(false);
  const scrollLockRef = useRef<ScrollLockState | null>(null);

  const close = useCallback((popHistory: boolean) => {
    if (!activeRef.current) return;
    activeRef.current = false;
    const token = tokenRef.current;
    tokenRef.current = null;
    const element = ref.current;
    const wasNative = nativeRef.current;
    nativeRef.current = false;
    setActive(false);
    if (scrollLockRef.current) {
      restorePageScroll(scrollLockRef.current);
      scrollLockRef.current = null;
    }
    if (wasNative || (element && getFullscreenElement(document) === element)) {
      void exitNativeFullscreen(document);
    }
    if (popHistory) removeFullscreenHistory(window.history, token);
  }, []);

  const enter = useCallback(() => {
    if (activeRef.current) return;
    const element = ref.current;
    if (!element) return;
    activeRef.current = true;
    const token = makeFullscreenToken();
    tokenRef.current = token;
    nativeRef.current = false;
    pushFullscreenHistory(window.history, token);
    scrollLockRef.current = lockPageScroll();
    setActive(true);
    if (!canUseNativeFullscreen(element, document)) return;
    // Call the native request directly from the tap/click handler so Safari keeps the user gesture.
    void requestNativeFullscreen(element).then((ok) => {
      if (!activeRef.current || tokenRef.current !== token) {
        if (ok) void exitNativeFullscreen(document);
        return;
      }
      if (ok && getFullscreenElement(document) === element) nativeRef.current = true;
    });
  }, []);

  const exit = useCallback(() => {
    close(true);
  }, [close]);

  useEffect(() => {
    const onPopState = () => {
      if (!activeRef.current) return;
      if (!isFullscreenHistoryState(window.history.state, tokenRef.current)) close(false);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [close]);

  useEffect(() => {
    if (!active) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!shouldCloseFullscreenOnEscape(event)) return;
      event.preventDefault();
      close(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, close]);

  useEffect(() => {
    const onFullscreenChange = () => {
      if (!activeRef.current) return;
      const element = ref.current;
      if (!element) return;
      if (getFullscreenElement(document) === element) {
        nativeRef.current = true;
        return;
      }
      // The user left native fullscreen (for example with Escape). Close the overlay too.
      if (nativeRef.current) close(true);
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
    };
  }, [close]);

  useEffect(
    () => () => {
      if (!activeRef.current) return;
      activeRef.current = false;
      tokenRef.current = null;
      nativeRef.current = false;
      if (scrollLockRef.current) {
        restorePageScroll(scrollLockRef.current);
        scrollLockRef.current = null;
      }
      if (ref.current && getFullscreenElement(document) === ref.current) {
        void exitNativeFullscreen(document);
      }
    },
    []
  );

  return { ref, active, enter, exit };
}
