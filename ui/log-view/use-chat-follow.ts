// A chat scroller that follows its bottom: LogView's live chat has one, and
// so has the previous conversation read over it.

import { useCallback, useRef, useState } from "react";

// True when the member has a text selection inside el.
export function selectionInside(el: HTMLElement): boolean {
  const sel = window.getSelection();
  return !!(
    sel &&
    !sel.isCollapsed &&
    sel.anchorNode &&
    el.contains(sel.anchorNode)
  );
}

export type ChatFollow = ReturnType<typeof useChatFollow>;

/** Give the scroller `attach` as its ref (or call it from one) and call
 *  `onScroll` at each scroll event. */
export function useChatFollow() {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // Whether the view follows the bottom. The ref mirrors the state for the
  // image load listener and the resize observer below, which must see the
  // member's latest scroll, not the value from the render that created them.
  const [following, setFollowingState] = useState(true);
  const followRef = useRef(true);
  const setFollowing = useCallback((follow: boolean) => {
    followRef.current = follow;
    setFollowingState(follow);
  }, []);
  const lastScrollTopRef = useRef(0);
  const stopRef = useRef<(() => void) | null>(null);

  // An image that loads late, or a scroller that shrinks (the composer),
  // moves the bottom with no logs change and no scroll event. Follow those
  // here: Safari before 27 has no scroll anchoring, and there the view stayed
  // where the old bottom was. Other growth is left alone: a card the member
  // expands at the bottom must open downward, not scroll away.
  const attach = useCallback((node: HTMLDivElement | null) => {
    scrollRef.current = node;
    lastScrollTopRef.current = 0;
    stopRef.current?.();
    stopRef.current = null;
    if (!node) return;
    const pin = () => {
      if (!followRef.current || selectionInside(node)) return;
      node.scrollTop = node.scrollHeight;
    };
    // load does not bubble; a capture listener sees every image inside, and
    // the diagrams and math that Markdown.tsx draws late.
    node.addEventListener("load", pin, true);
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(pin);
    observer?.observe(node);
    stopRef.current = () => {
      node.removeEventListener("load", pin, true);
      observer?.disconnect();
    };
  }, []);

  const onScroll = useCallback(() => {
    if (!scrollRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = scrollRef.current;
    // Only a move up leaves the bottom. Content that grew between a pin and
    // its scroll event (an image loading) widens the gap without moving the
    // view up, and the image load listener re-pins it.
    const movedUp = scrollTop < lastScrollTopRef.current;
    lastScrollTopRef.current = scrollTop;
    setFollowing(
      scrollHeight - scrollTop - clientHeight < 50 ||
        (followRef.current && !movedUp),
    );
  }, [setFollowing]);

  const toBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      // Not a move up, also when the content is shorter than it was.
      lastScrollTopRef.current = el.scrollTop;
    }
    setFollowing(true);
  }, [setFollowing]);

  return { scrollRef, following, setFollowing, attach, onScroll, toBottom };
}
