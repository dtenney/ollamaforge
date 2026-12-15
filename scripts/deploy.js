#!/usr/bin/env node
/**
 * scripts/deploy.js — Copy built extension artifacts to the VS Code extensions directory.
 *
 * Copies:
 *   dist/        → ~/.vscode/extensions/dtenney.ollamaforge-{version}/dist/
 *   webview/     → ~/.vscode/extensions/dtenney.ollamaforge-{version}/webview/
 *   package.json → ~/.vscode/extensions/dtenney.ollamaforge-{version}/package.json
 *
 * Run after: npm run bundle
 * Then run:  node scripts/verify-deploy.js
 */

const fs   = require('fs');
const path = require('path');
const os   = require('os');

const root = path.join(__dirname, '..');
const pkg  = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const publisher = 'dtenney';
const extName   = 'ollamaforge';
const extDir    = path.join(os.homedir(), '.vscode', 'extensions', `${publisher}.${extName}-${pkg.version}`);

function copyDir(src, dest) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        const srcPath  = path.join(src,  entry.name);
        const destPath = path.join(dest, entry.name);
        if (entry.isDirectory()) {
            copyDir(srcPath, destPath);
        } else {
            try {
                fs.copyFileSync(srcPath, destPath);
            } catch (err) {
                // Native .node files may be locked by VS Code — skip with a warning
                if (err.code === 'EPERM' || err.code === 'EBUSY') {
                    console.warn(`  ⚠ Skipped locked file: ${path.relative(dest, destPath)} (reload VS Code to pick up changes)`);
                } else {
                    throw err;
                }
            }
        }
    }
}

console.log(`Deploying OllamaForge v${pkg.version} → ${extDir}\n`);

if (!fs.existsSync(extDir)) {
    fs.mkdirSync(extDir, { recursive: true });
    console.log('  ✓ Created extension directory');
}

copyDir(path.join(root, 'dist'),    path.join(extDir, 'dist'));
console.log('  ✓ Copied dist/');

copyDir(path.join(root, 'webview'), path.join(extDir, 'webview'));
console.log('  ✓ Copied webview/');

fs.copyFileSync(path.join(root, 'package.json'), path.join(extDir, 'package.json'));
console.log('  ✓ Copied package.json');

console.log('\nDeploy complete. Running verification…\n');
