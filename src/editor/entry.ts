// Orca's entry for the .todo.md editor. The view itself lives in main.ts so it can be mounted
// again per test; here it runs once against the frame Orca provides.
import type { OrcaFrameApi } from 'orca/frame'
import { mountView } from './main'

await mountView(orca as OrcaFrameApi)
