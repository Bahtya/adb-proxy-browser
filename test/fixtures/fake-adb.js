#!/usr/bin/env node
// Stands in for `adb -s <serial> shell` in test/terminal.test.js. Reads stdin line by
// line and answers on stdout:
//   dump <n>   print n numbered lines, then "dump done"   (large output)
//   utf8       print a multi-byte char in two writes, 30ms apart (chunk boundaries)
//   exit       end the shell
//   anything else: "echo: <line>"
const readline = require('readline');
const fs = require('fs');

const args = process.argv.slice(2);

// Plays the phone's clipboard for test/clipboard.test.js: `cmd clipboard get-text`
// prints FAKE_CLIP_FILE, set-text '<text>' writes it; FAKE_CLIP_UNSUPPORTED=1 makes
// it an Android 11 phone that has no such command.
if (args.includes('clipboard')) {
  const file = process.env.FAKE_CLIP_FILE;
  if (process.env.FAKE_CLIP_UNSUPPORTED) {
    process.stdout.write('Unknown command: clipboard\n');
    process.exit(1);
  }
  if (args.includes('set-text')) {
    const text = args[args.length - 1].replace(/^'|'$/g, '').replace(/'\\''/g, "'");
    fs.writeFileSync(file, text);
  } else {
    process.stdout.write(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') + '\n' : '');
  }
  process.exit(0);
}

process.stdout.write(`fake-adb shell ${args.join(' ')}\n`);

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on('line', (line) => {
  const [cmd, arg] = line.trim().split(/\s+/);
  if (cmd === 'dump') {
    const n = Number(arg) || 0;
    let out = '';
    for (let i = 0; i < n; i++) out += `line ${i} ${'x'.repeat(24)}\n`;
    process.stdout.write(out);
    process.stdout.write('dump done\n');
    return;
  }
  if (cmd === 'utf8') {
    process.stdout.write(Buffer.from([0xe2]));
    setTimeout(() => process.stdout.write(Buffer.from([0x82, 0xac, 0x0a])), 30);
    return;
  }
  if (cmd === 'exit') {
    process.stdout.write('bye\n');
    process.exit(0);
  }
  process.stdout.write(`echo: ${line}\n`);
});
process.stdin.on('end', () => process.exit(0));
