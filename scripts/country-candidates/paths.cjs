const fs = require('node:fs');
const path = require('node:path');

// Shared parent/worker check: walk every existing ancestor before creating anything.
function localPath(root, relative, createDirectory = false) {
  if (typeof relative !== 'string' || !/^[A-Za-z0-9._/-]+$/.test(relative)
    || relative.split('/').some(p => !p || p === '.' || p === '..')) throw Object.assign(Error(`UNSAFE_PATH:${relative}`), {code: 'UNSAFE_PATH'});
  let current = fs.realpathSync(root);
  const parts = relative.split('/');
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    let stat;
    try {stat = fs.lstatSync(current);} catch (e) {
      if (e.code !== 'ENOENT') throw e;
      if (createDirectory) {
        try {fs.mkdirSync(current);} catch (e) {if (e.code !== 'EEXIST') throw e;}
        stat = fs.lstatSync(current); // Recheck a directory concurrently created by another run.
      }
    }
    // lstat catches dangling links too; a legitimate concurrently created directory is allowed.
    if (stat && (stat.isSymbolicLink() || (createDirectory || index < parts.length - 1) && !stat.isDirectory())) throw Object.assign(Error(`UNSAFE_PATH:${relative}`), {code: 'UNSAFE_PATH'});
  }
  return current;
}
module.exports = {localPath};
