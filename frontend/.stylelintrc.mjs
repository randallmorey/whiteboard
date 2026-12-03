export default {
  extends: ['stylelint-config-standard'],
  rules: {
    // Tailwind's Vite plugin resolves only the string form.
    'import-notation': 'string',
  },
};
