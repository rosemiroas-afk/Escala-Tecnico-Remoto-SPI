import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'docs/**/*', 'assets/**/*', 'node_modules/**/*', 'app.js', 'main.js']
  },
  firebaseRulesPlugin.configs['flat/recommended']
];
