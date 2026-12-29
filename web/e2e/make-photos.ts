import { photoPath } from './photos';

/** Runs once before all tests, so that no test spends its time limit on building the generator. */
export default function makePhotos(): void {
  photoPath(8660, 5773, 1);
  for (let seed = 1; seed <= 20; seed++) photoPath(4000, 3000, seed);
}
