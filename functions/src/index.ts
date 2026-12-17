// ClearView Routes server functions: everything that touches money runs here.
// Stage 1 sets up the project and shared helpers; functions are added stage by stage.
import { setGlobalOptions } from 'firebase-functions/v2'
import { initializeApp } from 'firebase-admin/app'

initializeApp()

// Keep costs predictable: no function scales past a handful of instances.
setGlobalOptions({ maxInstances: 5 })

// Helpers used by later stages: ./auth (requireAdmin) and ./audit (audit log).
