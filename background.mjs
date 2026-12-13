import { createShinyPlanner } from './planner.mjs';
import { installHost } from './extension-host.mjs';

// Listener registration is synchronous; no top-level await or network startup.
installHost(chrome, createShinyPlanner());
