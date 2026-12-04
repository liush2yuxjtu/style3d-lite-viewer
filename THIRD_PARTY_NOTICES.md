# Third-Party Notices

This repository bundles minimal, offline-ready copies of **Three.js** and **Google Draco** in `vendor/` so the viewer runs with zero CDN or network dependencies.

## Vendored Files and SHA-256 Checksums

| File | Upstream Project | Version | License | Local Modifications | SHA-256 |
| --- | --- | --- | --- | --- | --- |
| `vendor/three.module.min.js` | Three.js | r170 | MIT | None | `08fd7545d13d2c7fb65ab691530a802dafefd638596501854f267d0fb13c39e7` |
| `vendor/OrbitControls.js` | Three.js (`examples/jsm/controls/OrbitControls.js`) | r170 | MIT | None | `80efaadea4f8a636a65fb0bd08bfef62f3d93a0bb94e2e7500f23176c5c07f4e` |
| `vendor/OBJLoader.js` | Three.js (`examples/jsm/loaders/OBJLoader.js`) | r170 | MIT | None | `d7623bf8959fdbb95302730d5fe1510484b6d16ed975c90f43312ee57546c540` |
| `vendor/GLTFExporter.js` | Three.js (`examples/jsm/exporters/GLTFExporter.js`) | r170 | MIT | None | `76526d2be01c3fdf17c8efcf7c1c67dfd1ef30ede3196865eb69fa49196f80aa` |
| `vendor/GLTFLoader.js` | Three.js (`examples/jsm/loaders/GLTFLoader.js`) | r170 | MIT | Line 68: changed `import { toTrianglesDrawMode } from '../utils/BufferGeometryUtils.js';` to `'./BufferGeometryUtils.js'` for flat `vendor/` serving. | `8a7db5a19d1018d79fb9a7a8b8372f317682027321a67d86023002e264ea479d` |
| `vendor/BufferGeometryUtils.js` | Three.js (`examples/jsm/utils/BufferGeometryUtils.js`) | r170 | MIT | Trimmed to the `toTrianglesDrawMode` helper required by `GLTFLoader.js`. | `cb1ceed184be97cc5ea0f31a007f94b233cbd84b1b0ddc4160adc7d21f4c28e4` |
| `vendor/draco/draco_decoder.wasm` | Google Draco | 1.5.7 | Apache-2.0 | None | `c55a594e8ffd18426d36b27fea9618af3df5e173640a3e56d46f09d76f0574f2` |
| `vendor/draco/draco_wasm_wrapper.js` | Google Draco | 1.5.7 | Apache-2.0 | None | `e8049906ef3f8f75d3456c22a3f31bfdfe5b5b5bd09ccdec613b9e9a49d554d8` |

---

## Three.js (MIT License)

Source: https://github.com/mrdoob/three.js

```text
The MIT License

Copyright © 2010-2024 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

---

## Google Draco (Apache License 2.0)

Source: https://github.com/google/draco

```text
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this License, "Contribution"
      means any work of authorship that is sent to the Licensor or its
      representatives, including but not limited to communication on
      electronic mailing lists, source code control systems, and issue
      tracking systems that are managed by or on behalf of the Licensor for
      the purpose of discussing and improving the Work, but excluding
      communication that is conspicuously marked or otherwise designated in
      writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      applicable to whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against You or any other entity
      (including a cross-claim or counterclaim in a lawsuit) alleging that
      the Work or a Contribution incorporated within the Work constitutes
      direct or indirect patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the Work or
      Derivative Works thereof in Source or Object form, with or without
      modifications, provided that You meet the following conditions:

      (a) You must give any other recipients of the Work or Derivative
          Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright notices, patent notices,
          trademark notices, and attribution notices from the Source form
          of the Work, excluding those notices that do not pertain to any
          parts of the Work; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, in at least one of the following places:
          within a readable copy of the distributed NOTICE file; within the
          Source form of the Work; within a display generated by the
          Derivative Works; or within a display generated by the
          Derivative Works, if and wherever such third-party notices
          normally appear. The contents of the NOTICE file are for
          informational purposes only and do not modify the License. You
          may add Your own copyright notices and additional notices within
          the NOTICE file, provided that You do not modify the License.

      You may add Your own copyright notices and additional notices to
      Your own Derivative Works, and may provide additional or different
      license terms and conditions for use, reproduction, or distribution
      of Your own Derivative Works, and may provide additional or different
      license terms and conditions for use, reproduction, or distribution
      of the Derivative Works as a whole, provided Your use, reproduction,
      or distribution of the Work otherwise complies with the conditions
      stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to Licensor for inclusion in the Work shall be under the terms
      and conditions of this License. Notwithstanding the above, nothing
      herein shall supersede or execute the terms of this License.

   6. Trademarks. This License does not grant permission to use the Work or
      Derivative Works thereof, nor the names of its contributors, except as
      required for reasonable and customary use in describing the Work.

   7. Disclaimer of Warranty. Unless required by applicable law or agreed to
      in writing, Licensor provides the Work (and each Contributor provides
      its Contribution) on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS
      OF ANY KIND, either express or implied.

   8. Limitation of Warranty. In no event and under no legal theory, whether
      in tort (including negligence), contract, or otherwise, unless required
      by applicable law or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the Work.

   9. Accepting Warranty or Additional Liability. While redistributing the
      Work or Derivative Works thereof, You may choose to offer, and offer
      yourself, acceptance of support, warranty, or additional liability
      obligations and/or rights consistent with the Work.

   END OF TERMS AND CONDITIONS
```
