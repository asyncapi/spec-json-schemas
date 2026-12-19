const path = require('path');
/**
 * This script adds a new version of the spec with examples, by copying the latest one as baseline.
 */
const fs = require('fs');
// `npm run startNewVersion --new-version=x.x.x` exposes the flag to the script
// as the `npm_config_new_version` environment variable on every platform,
// including Windows, where Unix-style `VAR=value command` syntax does not work.
// The legacy `newVersion` variable and a positional argument are also accepted.
const inputNewVersion = process.env.npm_config_new_version || process.env.newVersion || process.argv[2];
//Regex taken from https://semver.org/#is-there-a-suggested-regular-expression-regex-to-check-a-semver-string
const versionRegex = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/; //NOSONAR

/**
 * Compare two semver version strings, e.g. `3.1.0` > `3.0.0` > `2.0.0-rc2`.
 *
 * @param {string} a first version
 * @param {string} b second version
 * @returns {number} negative if a < b, positive if a > b, 0 if equal
 */
function compareVersions(a, b) {
  const [aCore, aPre = ''] = a.split('+')[0].split('-', 2);
  const [bCore, bPre = ''] = b.split('+')[0].split('-', 2);
  const aParts = aCore.split('.').map(Number);
  const bParts = bCore.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (aParts[i] !== bParts[i]) return aParts[i] - bParts[i];
  }
  // A release is newer than any of its pre-releases: 2.0.0 > 2.0.0-rc2
  if (aPre === bPre) return 0;
  if (!aPre) return 1;
  if (!bPre) return -1;
  return aPre < bPre ? -1 : 1;
}

/**
 * Find the newest version directory inside a directory of version folders.
 *
 * @param {string} dir directory containing one folder per version
 * @returns {string} name of the newest version folder
 */
function latestVersionIn(dir) {
  const versions = fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && versionRegex.test(entry.name))
    .map((entry) => entry.name)
    .sort(compareVersions);
  if (versions.length === 0) {
    throw new Error(`No version directories found in ${dir}`);
  }
  return versions[versions.length - 1];
}

/**
 * Replace every occurrence of `/<fromVersion>/` with `/<toVersion>/` in all
 * JSON files below a directory. The version is matched literally, so dots in
 * it cannot match other characters the way an unescaped regex would.
 *
 * @param {string} dir directory to process recursively
 * @param {string} fromVersion version to replace
 * @param {string} toVersion replacement version
 */
function replaceVersionInJsonFiles(dir, fromVersion, toVersion) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      replaceVersionInJsonFiles(entryPath, fromVersion, toVersion);
    } else if (entry.name.endsWith('.json')) {
      const content = fs.readFileSync(entryPath, 'utf8');
      const updated = content.split(`/${fromVersion}/`).join(`/${toVersion}/`);
      if (updated !== content) {
        fs.writeFileSync(entryPath, updated);
      }
    }
  }
}

/**
 * Add the new AsyncAPI schema object as values to schemaFormat
 * 
 * If a major version change, replaces all old AsyncAPI schemaFormat values with fresh ones
 * if minor or fix, it add new ones
 */
function addNewSchemaVersion(newVersion, newVersionDir, latestVersion) {
  const newSchemaFormats = [
    `application/vnd.aai.asyncapi;version=${newVersion}`,
    `application/vnd.aai.asyncapi+json;version=${newVersion}`,
    `application/vnd.aai.asyncapi+yaml;version=${newVersion}`
  ];
  //Did the major version (first char) change from last to new version?
  const isMajorVersionChange = newVersion.charAt(0) !== latestVersion.charAt(0);
  const objFile = path.resolve(newVersionDir, 'multiFormatSchema.json');
  const obj = require(objFile);

  // Adapt all the MUST supported schema formats
  let mustSupportedSchemaFormats = obj && obj.else && obj.else.properties && obj.else.properties.schemaFormat && obj.else.properties.schemaFormat.anyOf && obj.else.properties.schemaFormat.anyOf[1] && obj.else.properties.schemaFormat.anyOf[1].enum ? obj.else.properties.schemaFormat.anyOf[1].enum : [];

  //Add new version to the list of available schemaFormat values
  if (mustSupportedSchemaFormats) {
    if (isMajorVersionChange) {
      //Remove all old AsyncAPI schema formats because we want a clean slate
      mustSupportedSchemaFormats = mustSupportedSchemaFormats.filter((format) => !format.includes('application/vnd.aai.asyncapi'));
    }
    //Add new schema formats
    mustSupportedSchemaFormats.push(...newSchemaFormats);
    obj.else.properties.schemaFormat.anyOf[1].enum = mustSupportedSchemaFormats;
  } else {
    throw new Error('Could not find object to add schemaFormat values to');
  }

  //Make sure new versions apply the right schema;
  const enumsForValidatingSchema = obj && obj.else && obj.else.allOf && obj.else.allOf[1] && obj.else.allOf[1].if && obj.else.allOf[1].if.properties && obj.else.allOf[1].if.properties.schemaFormat && obj.else.allOf[1].if.properties.schemaFormat.enum ? obj.else.allOf[1].if.properties.schemaFormat.enum : [];

  if (enumsForValidatingSchema) {
    //Add new schema formats
    enumsForValidatingSchema.push(...newSchemaFormats);
    obj.else.allOf[1].if.properties.schemaFormat.enum = enumsForValidatingSchema;
  } else {
    throw new Error('Could not find location for schemaFormats that applies the AsyncAPI Schema object to the schema property');
  }
  
  fs.writeFileSync(objFile, JSON.stringify(obj, null, 2));
}

/**
 * Adapt the root title and .asyncapi property
 */
function adaptRootObject(newVersion, newVersionDir) {
  const objFile = path.resolve(newVersionDir, 'asyncapi.json');
  const obj = require(objFile);
  obj.title = `AsyncAPI ${newVersion} schema.`;
  obj.properties.asyncapi.const = newVersion;
  fs.writeFileSync(objFile, JSON.stringify(obj, null, 2));
}

function addNewVersion(newVersion) {
  const newVersionDir = path.join('.', 'definitions', newVersion);
  const newExampleVersionDir = path.join('.', 'examples', newVersion);

  for (const dir of [newVersionDir, newExampleVersionDir]) {
    if (fs.existsSync(dir)) {
      console.error(`Directory ${dir} already exist and cannot be overwritten. Please create a different version.`);
      process.exit(1);
    }
  }

  //Use the newest version as baseline for the new one
  const latestVersion = latestVersionIn(path.join('.', 'definitions'));
  fs.cpSync(path.join('.', 'definitions', latestVersion), newVersionDir, { recursive: true });

  const latestExampleVersion = latestVersionIn(path.join('.', 'examples'));
  fs.cpSync(path.join('.', 'examples', latestExampleVersion), newExampleVersionDir, { recursive: true });

  // Replace $ref and $id paths such as `/3.0.0/` with new version (http://asyncapi.com/definitions/3.0.0/specificationExtension.json)
  replaceVersionInJsonFiles(newVersionDir, latestVersion, newVersion);

  // Replace .asyncapi version from old to new version
  // Replace old version in title with new version
  adaptRootObject(newVersion, newVersionDir);

  // Add new schemaFormat version entries
  addNewSchemaVersion(newVersion, newVersionDir, latestVersion);

  console.log(`New version added to ${newVersionDir}`);
}

if (!inputNewVersion || !versionRegex.test(inputNewVersion)) {
  console.error('Usage: npm run startNewVersion --new-version=x.x.x');
  console.error(`The new version ${inputNewVersion} must use semver versioning. `);
  process.exit(1);
} else {
  addNewVersion(inputNewVersion);
}
