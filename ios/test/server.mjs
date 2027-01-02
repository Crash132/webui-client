import { startServer } from '../../scripts/lib/server.mjs'

// Stands in for an Open WebUI server while the tests in ios/YavloUITests run. It prints its address.
console.log((await startServer()).url)
