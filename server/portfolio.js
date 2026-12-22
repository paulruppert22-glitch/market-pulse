import crypto from 'node:crypto';
import { getState, mutateState } from './state.js';
import { MAX_HOLDINGS, MAX_IMPORT_ROWS, copyHolding, parseHoldingFields } from './holdings.js';

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function ensurePortfolio(state) {
  if (!Array.isArray(state.portfolio)) state.portfolio = [];
  return state.portfolio;
}

export function getHoldings(userId) {
  const state = getState(userId);
  return (Array.isArray(state.portfolio) ? state.portfolio : []).map(copyHolding);
}

export function addHolding(userId, input) {
  return mutateState(userId, (state) => {
    const list = ensurePortfolio(state);
    if (list.length >= MAX_HOLDINGS) {
      throw httpError(400, `You can have up to ${MAX_HOLDINGS} holdings. Delete one first.`);
    }
    const fields = parseHoldingFields(input);
    const now = Date.now();
    const holding = { id: crypto.randomUUID(), ...fields, createdAt: now, updatedAt: now };
    list.push(holding);
    return { holding: copyHolding(holding), holdings: list.map(copyHolding) };
  });
}

export function updateHolding(userId, holdingId, input) {
  return mutateState(userId, (state) => {
    const list = ensurePortfolio(state);
    const holding = list.find((item) => item.id === holdingId);
    if (!holding) throw httpError(404, 'Holding not found.');
    const fields = parseHoldingFields(input, { existing: holding });
    Object.assign(holding, fields, { updatedAt: Date.now() });
    return { holding: copyHolding(holding), holdings: list.map(copyHolding) };
  });
}

export function deleteHolding(userId, holdingId) {
  return mutateState(userId, (state) => {
    const list = ensurePortfolio(state);
    const index = list.findIndex((item) => item.id === holdingId);
    if (index === -1) throw httpError(404, 'Holding not found.');
    const [removed] = list.splice(index, 1);
    return { deleted: true, id: removed.id, holdings: list.map(copyHolding) };
  });
}

// Adds rows from the screenshot preview or another bulk import. All rows are checked before any is saved.
export function importHoldings(userId, rawRows) {
  if (!Array.isArray(rawRows) || rawRows.length === 0) {
    throw httpError(400, 'Select at least one holding to add.');
  }
  if (rawRows.length > MAX_IMPORT_ROWS) {
    throw httpError(400, `You can add up to ${MAX_IMPORT_ROWS} holdings at a time.`);
  }
  return mutateState(userId, (state) => {
    const list = ensurePortfolio(state);
    if (list.length + rawRows.length > MAX_HOLDINGS) {
      throw httpError(400, `You can have up to ${MAX_HOLDINGS} holdings. Delete one first.`);
    }
    const parsed = rawRows.map((row, index) => {
      try {
        return parseHoldingFields(row);
      } catch (err) {
        throw httpError(err.status || 400, `Row ${index + 1}: ${err.message}`);
      }
    });
    const now = Date.now();
    const created = parsed.map((fields) => ({
      id: crypto.randomUUID(),
      ...fields,
      createdAt: now,
      updatedAt: now,
    }));
    list.push(...created);
    return { added: created.length, addedHoldings: created.map(copyHolding), holdings: list.map(copyHolding) };
  });
}
