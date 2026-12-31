import { photoPath } from './photos';

/** Runs once before all tests, so that no test spends its time limit on building the generator. */
export default function makePhotos(): void {
  for (const seed of [1, 2]) photoPath(8660, 5773, seed);
  for (let seed = 1; seed <= 20; seed++) photoPath(4000, 3000, seed);
}
