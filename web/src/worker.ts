import { createHandler } from './handler';
import type { Request, Response } from './protocol';

// The DOM and worker type libraries can't be loaded together, so name the two members used here.
const scope = self as unknown as {
  postMessage(message: Response, transfer: Transferable[]): void;
  onmessage: ((event: MessageEvent<Request>) => void) | null;
};

const handle = createHandler((response, transfer = []) => scope.postMessage(response, transfer));
scope.onmessage = (event) => void handle(event.data);
