const coreStore = require('./core-store');
const projectRegistry = require('./project-registry');
const ownerSid = require('./owner-sid');
const taskInbox = require('./task-inbox');
const evidenceCollector = require('./evidence-collector');

function createGovernanceCore(options = {}) {
  const store = coreStore.createCoreStore(options);
  store.initialize();
  const registry = projectRegistry.createProjectRegistry(store, options);
  const owner = ownerSid.createOwnerSidManager(store, options);
  const inbox = taskInbox.createTaskInbox(store, registry, owner, options);
  const evidence = evidenceCollector.createEvidenceCollector(store, options);
  return { store, registry, owner, inbox, evidence };
}

module.exports = {
  ...coreStore,
  ...projectRegistry,
  ...ownerSid,
  ...taskInbox,
  ...evidenceCollector,
  createGovernanceCore,
};
