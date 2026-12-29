using System.Collections.Generic;

namespace Gonogo.KSP
{
    /// <summary>One drag cube of a part as the game stores it: six values per figure, in face order +X, -X, +Y, -Y, +Z, -Z.</summary>
    internal readonly struct WeightedCube
    {
        public WeightedCube(float weight, float[] area, float[] drag, float[] depth, float[]? center = null, float[]? size = null)
        {
            Weight = weight;
            Area = area;
            Drag = drag;
            Depth = depth;
            Center = center;
            Size = size;
        }

        public float Weight { get; }
        public float[] Area { get; }
        public float[] Drag { get; }
        public float[] Depth { get; }

        /// <summary>The middle of the cube's box in the part's frame, x, y, z.</summary>
        public float[]? Center { get; }

        /// <summary>The size of the cube's box along the part's axes, x, y, z.</summary>
        public float[]? Size { get; }
    }

    /// <summary>The blend of a part's drag cubes the game holds as its weighted cube.</summary>
    internal readonly struct BlendedCube
    {
        public BlendedCube(float[] area, float[] drag, float[] depth, float[]? center = null, float[]? size = null)
        {
            Area = area;
            Drag = drag;
            Depth = depth;
            Center = center;
            Size = size;
        }

        public float[] Area { get; }
        public float[] Drag { get; }
        public float[] Depth { get; }

        /// <summary>The weighted middle of the cubes' boxes, absent when any cube that took a share had none.</summary>
        public float[]? Center { get; }

        /// <summary>The weighted size of the cubes' boxes, absent when any cube that took a share had none.</summary>
        public float[]? Size { get; }
    }

    /// <summary>The part's drag as the editor reports it: a cube, or the reason there is none.</summary>
    internal readonly struct DragFigure
    {
        public DragFigure(string model, BlendedCube? cube)
        {
            Model = model;
            Cube = cube;
        }

        public string Model { get; }
        public BlendedCube? Cube { get; }
    }

    /// <summary>
    /// The part's cube list averaged by each cube's weight, which is what the game
    /// does in flight when it sets a part's drag weights. A cube of weight zero
    /// (the parachute's named cubes, for one) takes no share, and a part whose
    /// weights sum to zero has no blended cube. The game fills its own weighted
    /// fields only once a part is in flight, so the editor reads the list.
    /// </summary>
    internal static class DragCubeBlend
    {
        /// <summary>
        /// Whether the figure <see cref="Resolve"/> gives can move with the weights of
        /// the part's cubes. A part flown with no drag, or as a plain shape, reads the
        /// same at any weights. A procedural part's do count: the game sets them as it
        /// draws the part's cube again.
        /// </summary>
        public static bool FollowsWeights(string model, bool none, bool procedural) =>
            !none && model != "none"
            && (procedural || !(model == "conic" || model == "cylindrical" || model == "spherical"));

        /// <summary>
        /// What the game would fly the part with. <paramref name="model"/> is the
        /// part's drag model by name in lower case, <paramref name="none"/> and
        /// <paramref name="procedural"/> are the cube list's own flags, and
        /// <paramref name="rendered"/> asks the game for a procedural part's cube.
        /// </summary>
        public static DragFigure Resolve(string model, bool none, bool procedural, IReadOnlyList<WeightedCube> cubes, System.Func<BlendedCube?>? rendered)
        {
            if (none || model == "none")
            {
                return new DragFigure("none", null);
            }

            if (procedural)
            {
                var drawn = rendered?.Invoke();
                return drawn == null ? new DragFigure("procedural", null) : new DragFigure("cube", drawn);
            }

            if (!FollowsWeights(model, none, procedural))
            {
                return new DragFigure(model, null);
            }

            var blend = Blend(cubes);
            return blend == null ? new DragFigure("unweighted", null) : new DragFigure("cube", blend);
        }

        /// <summary>
        /// The weight the game gives a named cube of a part sitting on the pad, for the
        /// modules that own cube names: a parachute packed, a deployable panel or
        /// antenna retracted, an engine with its shroud on or with none. <paramref name="shrouded"/>
        /// is null for a part with no shroud module. Null when
        /// no present module owns the name, so the stored weight stands. The editor's
        /// stored weights are all 1, which would blend every state of a part into one.
        /// </summary>
        public static float? RestingWeight(string cubeName, bool parachute, bool deployable, bool? shrouded)
        {
            if (parachute)
            {
                if (cubeName == "PACKED") return 1f;
                if (cubeName == "SEMIDEPLOYED" || cubeName == "DEPLOYED") return 0f;
            }

            if (deployable)
            {
                if (cubeName == "RETRACTED") return 1f;
                if (cubeName == "EXTENDED_A" || cubeName == "EXTENDED_B") return 0f;
            }

            if (shrouded is { } on)
            {
                if (cubeName == "Fairing") return on ? 1f : 0f;
                if (cubeName == "Clean") return on ? 0f : 1f;
            }

            return null;
        }

        /// <summary>
        /// The weight a cube is blended with: its resting weight for a part in the editor,
        /// and the weight the game holds for a part in flight.
        /// </summary>
        public static float WeightOf(string cubeName, float stored, bool atRest, bool parachute, bool deployable, bool? shrouded) =>
            (atRest ? RestingWeight(cubeName, parachute, deployable, shrouded) : null) ?? stored;

        public static BlendedCube? Blend(IReadOnlyList<WeightedCube> cubes)
        {
            var area = new float[6];
            var drag = new float[6];
            var depth = new float[6];
            var center = new float[3];
            var size = new float[3];
            var boxed = true;
            var total = 0f;
            for (var index = cubes.Count - 1; index >= 0; index--)
            {
                var cube = cubes[index];
                if (cube.Weight == 0f || !HasFaces(cube))
                {
                    continue;
                }

                total += cube.Weight;
                for (var face = 0; face < 6; face++)
                {
                    area[face] += cube.Area[face] * cube.Weight;
                    drag[face] += cube.Drag[face] * cube.Weight;
                    depth[face] += cube.Depth[face] * cube.Weight;
                }

                if (cube.Center == null || cube.Size == null || cube.Center.Length != 3 || cube.Size.Length != 3)
                {
                    boxed = false;
                    continue;
                }

                for (var axis = 0; axis < 3; axis++)
                {
                    center[axis] += cube.Center[axis] * cube.Weight;
                    size[axis] += cube.Size[axis] * cube.Weight;
                }
            }

            if (total == 0f)
            {
                return null;
            }

            var scale = 1f / total;
            for (var face = 0; face < 6; face++)
            {
                area[face] *= scale;
                drag[face] *= scale;
                depth[face] *= scale;
            }

            if (!boxed)
            {
                return new BlendedCube(area, drag, depth);
            }

            for (var axis = 0; axis < 3; axis++)
            {
                center[axis] *= scale;
                size[axis] *= scale;
            }

            return new BlendedCube(area, drag, depth, center, size);
        }

        private static bool HasFaces(WeightedCube cube) =>
            cube.Area != null && cube.Drag != null && cube.Depth != null
            && cube.Area.Length == 6 && cube.Drag.Length == 6 && cube.Depth.Length == 6;
    }
}
