'use strict';

const CONTRACT_DELIVERIES = new Set(['confirmation', 'confirmation_reminder', 'accept_receipt']);

function requireContractOperations() {
  if (['paused', 'display_paused'].includes(process.env.PA_CONTRACT_OPERATIONS)) {
    throw Error('contract_operations_paused');
  }
}

function requireContractDisplay() {
  if (process.env.PA_CONTRACT_OPERATIONS === 'display_paused') {
    throw Error('contract_operations_paused');
  }
}

module.exports = { CONTRACT_DELIVERIES, requireContractOperations, requireContractDisplay };
