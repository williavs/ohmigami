// Parts whose model or pins are wrong or not proven. A circuit with one is a picture, not something to build.
export const UNPROVEN_PARTS: Record<string, string> = {
  esp32c3supermini: 'the model is a different board (Adafruit QT Py), so the pin names sit on the wrong holes',
  tft28: 'the model is a 1.3 inch screen, not the 2.8 inch one',
  ky040: 'the order of its pins was never checked',
  cell18650: 'which end is plus was never checked',
};
