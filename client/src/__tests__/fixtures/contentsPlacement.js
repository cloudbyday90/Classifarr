/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/** What the test found for a library, at the lowest tested score that is not below the needed one. */
export const placementTest = (values = {}) => ({ finishedAt: '2027-01-02T06:10:00.000Z', confirmedAt: '2027-01-02T06:10:00.000Z', verifiedLevel: 85,
  threshold: { settings: 85, policy: 85, automatic: 85 }, neededShare: 85, withLibraryId: null,
  testedTitles: 1412, wouldPlace: 1131, wouldPlaceRight: 1128, ...values })

/** A library that is off and passes its test, as the server lists it, unless `values` says otherwise. */
export const placementEntry = (libraryId, name, values = {}) => ({ libraryId, name, mediaType: 'movie', enabled: false, enabledAt: null,
  state: 'off', notInUse: null, canEnable: true, cannotEnable: null, onlyOfItsKind: false, pair: null, test: placementTest(), notSeparableFrom: [],
  recent: null, ...values })

export const inUse = { enabled: true, enabledAt: '2027-01-03T06:10:00.000Z', state: 'in_use' }
export const notPassing = (reason, values = {}) => ({ canEnable: false, cannotEnable: reason, ...values })
/** On, but something keeps it from being used. Only a changed scoring can be confirmed. */
export const notInUse = (reason, values = {}) => ({ ...inUse, state: 'not_in_use', notInUse: reason,
  ...(reason === 'confirm_again' ? {} : notPassing(reason)), ...values })

export const placementList = (...libraries) => ({ libraries })

/** Two libraries that the test can't tell apart, as the server lists them. */
export const libraryPair = (values = {}) => ({ libraryIds: [1, 2], names: ['Fixture Attic', 'Fixture Barn'], mediaType: 'movie', notSeparable: true,
  pairLevel: 85, rule: null, ...values })
export const pairRule = (rule, chosenLibraryId, id = '0198f000-0000-7000-8000-000000000001') => ({ id, rule, chosenLibraryId })
