// Local QA command, intentionally absent from developer.mjs and all MCP tables.
import { issueQaBatch } from './installation-grant.mjs'
const [command,...files]=process.argv.slice(2)
try {
  if (!['setup','check'].includes(command)) throw Error('INVALID_REQUEST')
  console.log(JSON.stringify(await issueQaBatch(files,command==='check')))
} catch (error) {
  console.error(error.message==='RECOVERY_REQUIRED'?'RECOVERY_REQUIRED':'SETUP_NOT_COMPLETED')
  process.exitCode=1
}
