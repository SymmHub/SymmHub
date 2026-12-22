/**
 * dat-gui JavaScript Controller Library
 * http://code.google.com/p/dat-gui
 *
 * Copyright 2011 Data Arts Team, Google Creative Lab
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 */

import Controller from './Controller.js';
import dom from '../dom/dom.js';

/**
 * @class Provides a text input to alter the string property of an object.
 *
 * @extends dat.controllers.Controller
 *
 * @param {Object} object The object to be manipulated
 * @param {string} property The name of the property to be manipulated
 */
class StringController extends Controller {
  constructor(object, property) {
    super(object, property);

    const _this = this;
    let lastFinishedValue = _this.getValue();

    function commitValue() {
      const next = _this.__input.value;
      if (next !== _this.getValue()) {
        _this.setValue(next);
      }
    }

    function onFinish() {
      if (!_this.__onFinishChange) return;
      const v = _this.getValue();
      if (Object.is(v, lastFinishedValue)) return;
      lastFinishedValue = v;
      _this.__onFinishChange.call(_this, v);
    }

    function onFocus() {
      lastFinishedValue = _this.getValue();
    }

    function onBlur() {
      commitValue();
      onFinish();
    }

    this.__input = document.createElement('input');
    this.__input.setAttribute('type', 'text');

    dom.bind(this.__input, 'change', commitValue);
    dom.bind(this.__input, 'focus', onFocus);
    dom.bind(this.__input, 'blur', onBlur);
    dom.bind(this.__input, 'keydown', function (e) {
      if (e.keyCode === 13) {
        commitValue();
        onFinish();
      }
    });

    this.updateDisplay();

    this.domElement.appendChild(this.__input);
  }

  updateDisplay() {
    // Stops the caret from moving on account of:
    // keyup -> setValue -> updateDisplay
    if (!dom.isActive(this.__input)) {
      this.__input.value = this.getValue();
    }
    return super.updateDisplay();
  }
}

export default StringController;
