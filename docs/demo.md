# Try the MapLibre demo

Run the demo from the project root after `npm ci`. The command builds Better Map Draw
and starts a local server with Python 3.

```sh
npm run demo
```

Open [the demo](http://127.0.0.1:4173/examples/vanilla/).

1. Choose **Polygon**. Click at least three points on the map and choose
   **Done** or press Enter. Choose **Cancel** or press Escape to discard
   a draft.
2. Choose **Edit vertices**. Click or tap a vertex, then choose its
   destination. Open **Stored GeoJSON** to see the result.
3. Choose **Add example polygon** to load a feature from the app. Choose
   **Move**, pick an anchor on the polygon, then pick its destination.
   Pan or pinch between picks, or press Escape to cancel.
4. With **Enable snapping** checked, start a line near a dashed reference line.
   Select **Snap to intersections** and move the pointer near the crossing.
   Choose **Switch map style**. The dark style keeps the reference lines and
   hides the reference points. Check that you can still snap to the crossing.
5. Choose **Detach editor**. Switch styles again. The map's reference layers
   remain visible. Choose **Attach editor** to restore your drawing.
6. Select **Use the MapLibre toolbar** to try **Done** and **Cancel** on the map.
   Clear the checkbox to return to the app's buttons. Your drawing stays in place.
7. Choose **Circle**. Click the center. Move the pointer to preview the radius,
   then click the edge. Open **Stored GeoJSON** to see the circle as a Polygon.
   With **Enable snapping** checked, place another feature near the center or outline.
8. Choose **Resize shape** on the selected circle. Click or tap the blue
   edge handle, then place it and check the radius. Choose **Undo** or
   **Redo** to replay the resize.
9. Select a polygon. Choose **Hole (circle)** and click the center and edge
   inside the polygon. Use **Hole (polygon)** to place each vertex of a hole.
   Choose **Done** or press Enter to finish the polygon hole.
10. Select a line and choose **Extend line**. Click either endpoint. Add at
    least one vertex, then choose **Done** or press Enter.
11. Choose **Select**. Cmd-click on macOS or Ctrl-click on Windows and Linux
    to add or remove features. To select by area, choose **Box select** and
    click or tap two opposite corners, or drag a box with no modifier key.
    Shift-drag zooms the map. Use **Move** or drag any selected feature to
    move the group. [Group selection guide](integration.md#select-and-move-a-group)
12. On a touch screen, tap a feature to select it. Drag the body, a vertex,
    or a resize handle with one finger and lift to save. During another drag,
    put down a second finger and pinch. The map zooms and the editor discards
    the preview.
13. With the keyboard, choose **Box select** and press Space at each corner.
    Pan with the arrows between picks. Nudge the selected features with the
    arrows, or press `[` or `]` with one feature selected to choose a vertex
    or resize handle. Press Escape to leave handle editing or clear a selection.
    [Keyboard guide](integration.md#draw-and-edit-with-the-keyboard)
14. Select an ordinary feature or group and switch to **Select**. Enter a
    **Clockwise angle (°)** and **Scale factor**, then choose **Apply about map
    center**. Undo restores the whole selection's geometry in one step.
    [Rotate and scale](api.md#rotate-and-scale-a-selection)
15. Draw two overlapping polygons and choose **Select**. Clear the selection
    with Escape, then Cmd-click or Ctrl-click the subject first and the cutter
    second. Check the displayed order and choose **Cut polygon**.
    [Cut a polygon](integration.md#cut-a-polygon)
16. Draw a two-point line that runs through an ordinary polygon. In
    **Select**, pick the polygon and line in either order. Choose **Split
    polygon** to select the two results. [Split a polygon](integration.md#split-a-polygon)
17. In multi-feature mode, select two overlapping ordinary polygons and choose
    **Merge polygons**. The merged area stays selected. [Merge polygons](integration.md#merge-polygons)
18. Choose **Freehand line**. Drag with the primary mouse button or one finger,
    then release to save. Undo removes the stroke in one step.
    [Draw a freehand line](integration.md#draw-a-freehand-line)
19. Choose **Trace boundary**. Pick two points on the same dashed reference
    line or polygon ring. Review the route and choose **Done**. On a ring,
    try **Other route** before saving. [Trace a boundary](integration.md#trace-a-boundary)
