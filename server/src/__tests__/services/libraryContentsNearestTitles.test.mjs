/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { createNearestTitlesFinder } from '../../services/libraryContentsNearestTitles.mjs';

/** Descriptions on a circle: the nearer two angles are, the more alike the descriptions. */
const describeAll = angles => ({ status: 'available', dimensions: 2, hashes: Object.keys(angles),
  vectors: Float32Array.from(Object.values(angles).flatMap(degrees => [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)])) });
const title = (key, hashes, change = {}) => ({ key, group: key, libraryIds: [1], hashes: [hashes].flat(), ...change });
const near = degrees => expect.closeTo(Math.cos(degrees * Math.PI / 180), 5);

describe('createNearestTitlesFinder', () => {
  const angles = describeAll({ a: 0, b: 10, c: 20, d: 30, e: 40, f: 50, g: 60 });
  const all = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((hash, index) => title(`movie:${index}`, hash, { libraryIds: [index] }));

  test('finds the five nearest titles, the nearest first, without the title itself', () => {
    expect(createNearestTitlesFinder(all, angles)(all[0])).toEqual({ status: 'available',
      items: [1, 2, 3, 4, 5].map(index => ({ libraryIds: [index], similarity: near(index * 10) })) });
  });

  test('leaves out copies under other IDs and identical descriptions', () => {
    const titles = [title('movie:0', 'a'), title('movie:7', 'a'), title('source:x', 'b', { group: 'movie:0' }), title('movie:2', ['b', 'c']), title('movie:3', 'd')];
    expect(createNearestTitlesFinder(titles, angles)(titles[0]).items).toEqual([
      { libraryIds: [1], similarity: near(20) }, { libraryIds: [1], similarity: near(30) }]);
  });

  test('counts a title with two descriptions once, and every title that shares one', () => {
    const titles = [title('movie:0', 'a'), title('movie:1', ['b', 'c'], { libraryIds: [1, 2] }), title('movie:3', 'd', { libraryIds: [3] }), title('movie:2', 'd', { libraryIds: [4] })];
    expect(createNearestTitlesFinder(titles, angles)(titles[0]).items.map(({ libraryIds }) => libraryIds)).toEqual([[1, 2], [4], [3]]);
  });

  test('tells a title without a description from a comparison that is not there', () => {
    const missing = { status: 'missing' };
    expect(createNearestTitlesFinder(all, angles)(title('movie:9', []))).toEqual(missing);
    expect(createNearestTitlesFinder(all, angles)(title('movie:9', 'not prepared'))).toEqual(missing);
    const none = { hashes: [], vectors: new Float32Array(0), dimensions: 0 };
    expect(createNearestTitlesFinder(all, { status: 'available', ...none })(all[0])).toEqual({ status: 'available', items: [] });
    expect(createNearestTitlesFinder(all, { ...angles, status: 'failed' })(all[0])).toEqual({ status: 'failed', items: [] });
  });
});
