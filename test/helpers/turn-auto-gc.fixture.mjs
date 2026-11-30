import { createTurnAuto } from '../../lib/turn-auto.js'

const nextJob = () => new Promise((resolve) => setImmediate(resolve))
const native = function nativeCurrent() { return null }
const makeAgent = () => ({ session: {}, model: { current: native } })

async function becameCollectable(register) {
  const controller = createTurnAuto({})
  const ref = (() => {
    const agent = makeAgent()
    if (register) controller.created(agent)
    return new WeakRef(agent)
  })()
  // WeakRef targets are kept alive for the current JS job. Cross a job boundary
  // on both sides of GC so this probes retention rather than that specification
  // detail. The unregistered control must be collected or the probe is invalid.
  for (let index = 0; index < 3; index += 1) {
    await nextJob()
    global.gc()
  }
  await nextJob()
  return ref.deref() === undefined
}

async function collect() {
  const controlCollected = await becameCollectable(false)
  const installedCollected = await becameCollectable(true)
  return { controlCollected, installedCollected }
}

function dispose() {
  const ownController = createTurnAuto({})
  const ownAgent = makeAgent()
  ownController.created(ownAgent)
  if (ownAgent.model.current === native) throw new Error('the fixture did not install its own wrapper')
  ownController.dispose()

  const thirdPartyController = createTurnAuto({})
  const thirdPartyAgent = makeAgent()
  thirdPartyController.created(thirdPartyAgent)
  const effortRouterWrapper = thirdPartyAgent.model.current
  const thirdParty = function thirdPartyCurrent(...args) {
    return effortRouterWrapper.apply(this, args)
  }
  thirdPartyAgent.model.current = thirdParty
  thirdPartyController.dispose()

  return {
    ownRestored: ownAgent.model.current === native,
    thirdPartyPreserved: thirdPartyAgent.model.current === thirdParty,
  }
}

const scenario = process.argv[2]
if (scenario === 'collect') console.log(JSON.stringify(await collect()))
else if (scenario === 'dispose') console.log(JSON.stringify(await dispose()))
else throw new Error('unknown scenario: ' + scenario)
