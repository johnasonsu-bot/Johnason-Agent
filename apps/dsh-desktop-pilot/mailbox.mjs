import { constants, closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join, normalize, parse } from 'node:path';
import { MAX_RECORD_BYTES, parseRecord } from './contracts.mjs';

const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;
const sameVersion = (a, b) => sameFile(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
function requirePrivate(stat, directory = false) {
  if (!(directory ? stat.isDirectory() : stat.isFile()) || stat.uid !== process.getuid()
    || (stat.mode & 0o7777) !== (directory ? 0o700 : 0o600)
    || (!directory && (stat.nlink !== 1 || stat.size > MAX_RECORD_BYTES))) {
    throw new Error('Mailbox requires private, owner-only regular files and directory');
  }
}

export function validateRoot(root) {
  if (typeof root !== 'string' || !isAbsolute(root) || root.includes('\0') || normalize(root) !== root || root === '/') {
    throw new Error('An absolute normalized private mailbox path is required');
  }
}

/** O_NOFOLLOW + descriptor metadata and identity rechecks fail closed on changed paths. */
export function withMailbox(root, callback) {
  validateRoot(root);
  // Walk before creating: recursive mkdir would follow a symlink in an ancestor.
  let component = parse(root).root;
  for (const segment of root.slice(component.length).split('/')) {
    component = join(component, segment);
    let stat;
    try { stat = lstatSync(component); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      try { mkdirSync(component, { mode: 0o700 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      stat = lstatSync(component);
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Mailbox paths must not contain symlinks');
  }
  const before = lstatSync(root);
  requirePrivate(before, true);
  const directory = openSync(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(directory);
    requirePrivate(opened, true);
    if (!sameFile(before, opened)) throw new Error('Mailbox directory changed');
    const check = () => {
      const current = lstatSync(root), pinned = fstatSync(directory);
      requirePrivate(current, true);
      requirePrivate(pinned, true);
      if (!sameFile(current, opened) || !sameFile(pinned, opened)) throw new Error('Mailbox directory changed');
    };
    const path = name => {
      if (!/^[a-zA-Z0-9._-]+$/.test(name) || name === '.' || name === '..') throw new Error('Invalid mailbox filename');
      check();
      return join(root, name);
    };
    const read = name => {
      let fd;
      try { fd = openSync(path(name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
      catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
      try {
        const initial = fstatSync(fd);
        requirePrivate(initial);
        const bytes = Buffer.alloc(MAX_RECORD_BYTES + 1);
        let count = 0, length;
        while ((length = readSync(fd, bytes, count, bytes.length - count, null)) > 0) {
          count += length;
          if (count > MAX_RECORD_BYTES) throw new Error('Mailbox record too large');
        }
        const after = fstatSync(fd), current = lstatSync(path(name));
        requirePrivate(after);
        requirePrivate(current);
        if (!sameVersion(initial, after) || !sameVersion(after, current) || count !== initial.size) throw new Error('Mailbox record changed');
        return parseRecord(bytes.subarray(0, count));
      } finally { closeSync(fd); }
    };
    const create = (name, value) => {
      const bytes = Buffer.from(JSON.stringify(value));
      if (bytes.length > MAX_RECORD_BYTES) throw new Error('Mailbox record too large');
      const fd = openSync(path(name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try {
        const initial = fstatSync(fd);
        requirePrivate(initial);
        writeFileSync(fd, bytes);
        fsyncSync(fd);
        const after = fstatSync(fd), current = lstatSync(path(name));
        requirePrivate(after);
        requirePrivate(current);
        if (!sameFile(initial, after) || !sameVersion(after, current)) throw new Error('Mailbox record changed');
      } finally { closeSync(fd); }
    };
    const move = (from, to) => { renameSync(path(from), path(to)); check(); };
    const lock = callback => {
      const lockId = randomUUID();
      try { create('.proposal-lock', { lockId }); }
      catch (error) {
        if (error.code === 'EEXIST') throw new Error('Mailbox busy: proposal writer active or retained lock requires manual review');
        throw error;
      }
      try { return callback(); }
      finally {
        // Release by moving to a unique retained artifact; never delete evidence.
        const held = read('.proposal-lock');
        if (held?.lockId !== lockId) throw new Error('Mailbox lock changed');
        move('.proposal-lock', `.completed-lock-${lockId}.json`);
      }
    };
    return callback({ read, create, move, lock });
  } finally { closeSync(directory); }
}
