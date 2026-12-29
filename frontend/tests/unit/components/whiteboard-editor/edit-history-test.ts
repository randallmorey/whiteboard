import { module, test } from 'qunit';
import EditHistory from 'whiteboard-frontend/components/whiteboard-editor/edit-history';
import EditorSelection from 'whiteboard-frontend/components/whiteboard-editor/editor-selection';
import LiveDrawing from 'whiteboard-frontend/components/whiteboard-editor/live-drawing';
import StrokeStyle from 'whiteboard-frontend/components/whiteboard-editor/stroke-style';
import { SVG_NS, type Path } from 'whiteboard-frontend/utils/drawing';

const PATH: Path = {
  id: 'p0',
  strokeColor: 'text-foreground',
  strokeWidth: 4,
  d: 'M0 0L1 1',
};

/**
 * @returns a history of an empty drawing, the drawing, and what the history
 *          reports, in order
 */
function setup() {
  const steps: string[] = [];
  const drawing = new LiveDrawing();
  drawing.attach(document.createElementNS(SVG_NS, 'svg'));
  const style = new StrokeStyle();
  const history = new EditHistory({
    drawing,
    selection: new EditorSelection(drawing, style),
    style,
    report: {
      /**
       * @param path - the path drawn
       * @returns how many reports that makes
       */
      onCreate: (path) => steps.push(`create ${path.id}`),
      /**
       * @param id - the path changed
       * @returns how many reports that makes
       */
      onUpdate: (id) => steps.push(`update ${id}`),
      /**
       * @param id - the path deleted
       * @returns how many reports that makes
       */
      onDelete: (id) => steps.push(`delete ${id}`),
    },
    /**
     * @returns how many reports that makes
     */
    onChange: () => steps.push('change'),
  });
  return { drawing, history, steps };
}

module('Unit | Component | whiteboard-editor | EditHistory', function () {
  test('with nothing to undo or redo, both do nothing', function (assert) {
    const { history, steps } = setup();

    history.undo();
    history.redo();

    assert.deepEqual(steps, []);
    assert.true(history.cannotUndo);
    assert.true(history.cannotRedo);
  });

  test('an edit is undone and redone, reported each time', function (assert) {
    const { drawing, history, steps } = setup();
    drawing.add(PATH);
    history.record([{ id: PATH.id, before: null, after: PATH }]);

    history.undo();
    assert.strictEqual(drawing.paths.length, 0);
    assert.true(history.cannotUndo);
    history.redo();
    assert.strictEqual(drawing.paths.length, 1);
    assert.true(history.cannotRedo);

    assert.deepEqual(steps, [
      'change',
      'delete p0',
      'change',
      'create p0',
      'change',
    ]);
  });
});
