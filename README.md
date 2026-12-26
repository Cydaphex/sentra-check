# Sentra check

A read-only check and drive recorder for a 2018 Nissan Sentra, through an OBDLink EX adapter on an Android phone
(USB-C OTG adapter needed) or a computer. Open the page in Chrome.

- `sentra.js` refuses any command that is not on its short list of reads.
- `live.js` turns those broadcasts into the live dashboard shown while "Record everything" runs. Readings without a published layout
  are labelled as unconfirmed.
- `listen.js` is the "Record everything" mode. It sends the car nothing and saves every message the car broadcasts, one per line
  (id then data, in hex), with `#T` lines giving milliseconds since the start.
- "Read everything, parked" (`sweep` in `sentra.js`) asks each computer that answers for its standard values and for ranges of Nissan
  values, with plain reads only. It stops if the car moves and never opens a special diagnostic session.
- Results stay in the browser on the device until you share or delete them. Nothing is uploaded.
- Works offline after the first visit.
- Add `?practice=judder` or `?practice=healthy` to the address for a practice run with made-up numbers.

Don't use it while driving. Test with `node test.mjs`.

The transmission data layouts are adapted from [OBDb](https://github.com/OBDb) (Nissan Versa, Rogue and Kicks),
licensed CC BY-SA 4.0. Broadcast ids are cross-checked with [opendbc](https://github.com/commaai/opendbc) (MIT). They are not confirmed on a 2018 Sentra.
