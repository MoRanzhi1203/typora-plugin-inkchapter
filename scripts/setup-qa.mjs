// Local QA command, intentionally absent from developer.mjs and all MCP tables.
import { issueQaBatch,migrateQaSource } from './installation-grant.mjs'
import { extendQaBatch } from './qa-trust.mjs'
import { reviewFailureMessage } from '../tools/inkchapter-broker/review-result.mjs'
const [command,...files]=process.argv.slice(2)
try {
  if (['migrate-source','check-source'].includes(command) && files.length===1)
    console.log(JSON.stringify(await migrateQaSource(files[0],command==='check-source')))
  else if (['resources','check-resources'].includes(command)) console.log(JSON.stringify(await extendQaBatch(files,command==='check-resources')))
  else if (['setup','check'].includes(command)) console.log(JSON.stringify(await issueQaBatch(files,command==='check')))
  else throw Error('INVALID_REQUEST')
} catch (error) {
  console.error(reviewFailureMessage(error)??(error.message==='RECOVERY_REQUIRED'?'RECOVERY_REQUIRED':'SETUP_NOT_COMPLETED'))
  process.exitCode=1
}
