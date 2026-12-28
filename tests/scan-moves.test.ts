import { describe, expect, it } from 'vitest';
import { afterRemoval, behind, depth, hasCamera, type View } from '../src/tools/scan/views';
import { carries, FIT, resist, Speed, wayOf, within, zoomAt } from '../src/ui/gesture';

describe('moving around the scanner', () => {
  const page = (id: string, from: 'pages' | 'camera'): View => ({ at: 'page', id, from });

  it('goes back one thing at a time', () => {
    const trail = (view: View): string[] => (view.at === 'pages' ? ['pages'] : [view.at, ...trail(behind(view))]);
    expect(trail({ at: 'corners', id: 'a', from: 'camera' })).toEqual(['corners', 'page', 'camera', 'pages']);
    expect(trail({ at: 'retake', id: 'a', from: 'pages' })).toEqual(['retake', 'page', 'pages']);
    expect(depth({ at: 'corners', id: 'a', from: 'camera' })).toBe(3);
    expect(depth({ at: 'pages' })).toBe(0);
  });

  it('keeps the camera on behind a page that was opened from it', () => {
    expect([hasCamera(page('a', 'camera')), hasCamera(page('a', 'pages')), hasCamera({ at: 'retake', id: 'a', from: 'pages' }), hasCamera({ at: 'pages' })]).toEqual([true, false, true, false]);
  });

  it('shows what comes next in the row when the open page is removed', () => {
    const row = ['a', 'b', 'c'];
    expect(afterRemoval(page('b', 'pages'), row, ['b'])).toEqual(page('c', 'pages'));
    expect(afterRemoval(page('c', 'pages'), row, ['c'])).toEqual(page('b', 'pages'));
    expect(afterRemoval(page('c', 'camera'), row, ['c'])).toEqual({ at: 'camera' });
    expect(afterRemoval(page('a', 'pages'), ['a'], ['a'])).toEqual({ at: 'pages' });
    expect(afterRemoval(page('a', 'camera'), row, ['c'])).toEqual(page('a', 'camera'));
    expect(afterRemoval({ at: 'camera' }, row, ['c'])).toEqual({ at: 'camera' });
  });
});

describe('gestures', () => {
  it('tells swipes from taps, and one way from another', () => {
    expect([wayOf(3, -4), wayOf(-30, 12), wayOf(30, 12), wayOf(8, -40), wayOf(8, 40)]).toEqual([null, 'left', 'right', 'up', 'down']);
  });

  it('counts a long swipe or a quick one, but not one that turned back', () => {
    expect(carries(90, 0, 70)).toBe(true);
    expect(carries(30, 0.8, 70)).toBe(true);
    expect(carries(40, 0.1, 70)).toBe(false);
    expect(carries(120, -0.6, 70)).toBe(false);
  });

  it('measures speed at the end of a movement only', () => {
    const speed = new Speed();
    for (let t = 0; t <= 500; t += 10) speed.add(t < 400 ? 0 : (t - 400) * 2, 0, t);
    expect(speed.get().x).toBeCloseTo(2, 1);
  });

  it('gives way less the further it is pulled', () => {
    expect(resist(20)).toBeGreaterThan(resist(200) / 10);
    expect(resist(5000)).toBeLessThan(60);
    expect(resist(-50)).toBe(-resist(50));
  });

  it('zooms around the finger, and keeps the picture in sight', () => {
    const near = zoomAt(FIT, { x: 100, y: 200 }, 2);
    expect(near).toEqual({ scale: 2, x: -100, y: -200 });
    expect(zoomAt(near, { x: 100, y: 200 }, 0.2)).toEqual({ scale: 1, x: 0, y: 0 });
    const frame = { width: 400, height: 600 };
    const sheet = { width: 400, height: 560 };
    expect(within({ scale: 2, x: 300, y: 900 }, frame, sheet)).toEqual({ scale: 2, x: 0, y: -40 });
    expect(within({ scale: 2, x: -9000, y: -9000 }, frame, sheet)).toEqual({ scale: 2, x: -400, y: -560 });
    expect(within({ scale: 1, x: 50, y: -70 }, frame, sheet)).toEqual({ scale: 1, x: 0, y: 0 });
    // A narrow receipt stays in the middle until it is wider than the screen.
    expect(within({ scale: 1.5, x: 0, y: -20 }, frame, { width: 100, height: 600 }).x).toBeCloseTo(-100);
  });
});
