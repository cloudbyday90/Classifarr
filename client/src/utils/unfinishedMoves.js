/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

const TITLE_CHANGED = 'move_classification_changed'
const SETTINGS_CHANGED = 'The Radarr/Sonarr settings of one of the two libraries changed after the move started.'

const REASONS = {
  move_source_remains: 'The old folder still exists. If the new folder holds every file, delete the old folder and check again. ' +
    'If the files are back in the old folder, give up and move the title again.',
  move_destination_missing: 'The new folder is missing. If the files are in the old folder, give up and move the title again.',
  move_content_changed: 'The files in the new folder are not the ones Classifarr started with. Look at both folders.',
  move_remote_identity_changed: 'Radarr/Sonarr no longer has this title, or has another title in its place.',
  move_remote_path_changed: 'Radarr/Sonarr points to a folder that is neither the old nor the new one.',
  move_mapping_changed: SETTINGS_CHANGED,
  move_mapping_invalid: SETTINGS_CHANGED,
  move_root_changed: 'The new folder is no longer inside a root folder of Radarr/Sonarr.',
  move_config_missing: 'The Radarr/Sonarr connection of this move was removed or switched off.',
  move_library_changed: 'One of the two libraries was removed or switched off.',
  [TITLE_CHANGED]: 'The title changed in Classifarr or was removed from History after the move started. This move cannot be finished.',
  move_files_arrived: 'Files arrived for this title before it was moved. Check again to move them too.',
  move_files_left_behind: 'Radarr/Sonarr uses the new folder, but files arrived in the old one. Move them to the new folder, then check again.',
  move_dependency_unavailable: 'Classifarr could not reach Radarr/Sonarr, the folders or its database.',
}
const LOST_LIBRARY = 'a library that no longer exists'

/** What an unfinished move means to the operator, and what can be done about it. */
export function describeUnfinishedMove(move) {
  const reason = move.reason_code
  // Without a reason no check failed yet: the move is running, or its first check comes by itself.
  const hasFailed = Boolean(reason)
  return {
    heading: move.title ?? 'A title that is no longer in History',
    title: move.title ?? 'a title that is no longer in History',
    source: move.source_library ?? LOST_LIBRARY,
    target: move.target_library ?? LOST_LIBRARY,
    reason: hasFailed ? REASONS[reason] ?? `Classifarr could not confirm this move. Reason: ${reason}.` : 'Being moved or checked.',
    isWaiting: hasFailed && move.state !== 'needs_attention',
    canCheck: hasFailed && reason !== TITLE_CHANGED,
    canGiveUp: hasFailed,
    /** Files and path were checked. Only the record in Classifarr is missing. */
    isInPlace: move.state === 'files_verified',
    isInHistory: Boolean(move.title),
  }
}

const FOLDERS = { present: 'is there', absent: 'is not there' }
const ARR = { old_folder: 'points to the old folder', new_folder: 'points to the new folder', other_folder: 'points to another folder',
  not_found: 'no longer has this title' }

/** What Classifarr saw when a move was given up, in three sentences. */
export const describeObservation = ({ oldFolder, newFolder, arr }) => [
  `The old folder ${FOLDERS[oldFolder] ?? 'could not be looked at'}.`,
  `The new folder ${FOLDERS[newFolder] ?? 'could not be looked at'}.`,
  `Radarr/Sonarr ${ARR[arr] ?? 'could not be asked'}.`,
]
