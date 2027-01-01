// Buttons that ask for a second tap before they do something that cannot be
// taken back. The question shows in place of the button's own label.

const SECOND_TAP_MILLISECONDS = 3000;

const armedButtons = new Map(); // button -> { usualText, timer }

function disarmButton(button) {
  const armed = armedButtons.get(button);
  if (armed === undefined) {
    return;
  }
  clearTimeout(armed.timer);
  button.querySelector(".button-label").textContent = armed.usualText;
  armedButtons.delete(button);
}

export function disarmButtons() {
  for (const button of [...armedButtons.keys()]) {
    disarmButton(button);
  }
}

// Runs the action at the second tap, within a few seconds of the first.
export function askTwice(button, question, action) {
  if (armedButtons.has(button)) {
    disarmButton(button);
    action();
    return;
  }
  disarmButtons();
  const label = button.querySelector(".button-label");
  const timer = setTimeout(() => disarmButton(button), SECOND_TAP_MILLISECONDS);
  armedButtons.set(button, { usualText: label.textContent, timer });
  label.textContent = question;
}
