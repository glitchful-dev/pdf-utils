import { useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Lets the browser's Back, and the swipe from the side of the screen, close what is open one step at a time
 * instead of leaving the site. `steps` is how many things are open, and `back` closes the one in front.
 */
export function useBack(steps: number, back: () => void, enabled: boolean) {
  const latest = useRef({ steps, back });
  latest.current = { steps, back };
  const mark = useRef('');
  const at = useRef(0);
  const leaving = useRef(false);

  const sync = useRef(() => {
    if (leaving.current) return; // The history is on its way somewhere. It is looked at again when it arrives.
    const wanted = latest.current.steps;
    while (at.current < wanted) history.pushState({ scan: mark.current, step: ++at.current }, '');
    if (at.current > wanted) {
      leaving.current = true;
      history.go(wanted - at.current);
    }
  });

  useLayoutEffect(() => {
    if (!enabled) return;
    mark.current = `${Date.now()} ${Math.random()}`; // Not to be taken for one that a reload left behind.
    const arrived = () => {
      at.current = history.state?.scan === mark.current ? history.state.step : 0;
      const asked = !leaving.current;
      leaving.current = false;
      if (asked) for (let n = latest.current.steps - at.current; n > 0; n--) latest.current.back();
      else sync.current();
    };
    window.addEventListener('popstate', arrived);
    // What was open before a reload is closed now. Steps left from it would each swallow one Back.
    if (history.state?.scan) {
      leaving.current = true;
      history.go(-history.state.step);
    }
    return () => window.removeEventListener('popstate', arrived);
  }, [enabled]);

  // Before the camera starts: an iPhone has been known to ask for it again when the address changes.
  useLayoutEffect(() => {
    if (enabled) sync.current();
  }, [enabled, steps]);

  useEffect(
    () => () => {
      if (at.current && history.state?.scan === mark.current) history.go(-at.current);
      at.current = 0;
    },
    [],
  );
}
