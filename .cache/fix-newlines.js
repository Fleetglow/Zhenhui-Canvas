const fs = require('fs');
const path = 'D:/AI/ZhenHui Canvas/.cache/verify-generation.js';
let text = fs.readFileSync(path, 'utf8');
text = text.split('\\n').join(String.fromCharCode(10));
fs.writeFileSync(path, text);
