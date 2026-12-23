using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// The <c>vessel.parts</c> channel source: the payload last given for a craft
    /// stands until some part reading of that craft moves from it by more than that reading's
    /// resolution, so a craft doing nothing new sends no new part tree. Part
    /// temperatures resolve to 1 K, resource amounts to 0.01 units or a ten
    /// thousandth of the tank, flows to one percent, and a coordinate (a place,
    /// a size, a direction, an element of a moved mesh's matrix or of a fairing's
    /// rings) to 0.2 mm. A tank reaching empty or full, a flow starting or
    /// stopping, and any other difference are sent at once.
    /// </summary>
    public sealed class VesselPartsHold
    {
        private const double TemperatureResolutionKelvin = 1.0;
        private const double AmountResolution = 0.01;
        private const double AmountShareOfTank = 1e-4;
        private const double FlowShare = 0.01;
        private const double FlowResolution = 1e-4;

        /* Metres, or unitless in a direction or a matrix. A mesh's matrix is rounded to 1e-4 where it is read, so a reading on a rounding edge steps by that much with nothing moving. */
        private const double CoordinateResolution = 2e-4;

        /// <summary>UT after its last reading at which a craft's payload is let go; its next reading is then given afresh.</summary>
        public const double ForgetAfterUt = 3600.0;

        private const double SweepIntervalUt = 60.0;

        private readonly Dictionary<string, Held> _heldByCraft = new Dictionary<string, Held>(StringComparer.Ordinal);
        private double _sweptUt;

        private sealed class Held
        {
            public object? Wire;
            public double ReadUt;
        }

        public object? BuildWire(KspSnapshot? snapshot)
        {
            var next = VesselPartsViewProvider.BuildPartsWire(snapshot);
            if (snapshot == null)
            {
                return null;
            }

            LetGoOfCraftNotRead(snapshot.Ut);
            var craft = CraftOf(snapshot);
            /* No parts in this reading is a turn that did not read them, so what is held still stands. */
            if (next == null)
            {
                return null;
            }

            if (!_heldByCraft.TryGetValue(craft, out var held))
            {
                held = new Held();
                _heldByCraft[craft] = held;
            }

            held.ReadUt = snapshot.Ut;
            /* Measured from what was last given, so a slow drift adds up until it is sent. */
            if (held.Wire == null || !Same(held.Wire, next, null, null))
            {
                held.Wire = Shared(held.Wire, next);
            }

            return held.Wire;
        }

        private static string CraftOf(KspSnapshot snapshot) =>
            snapshot.Values.TryGetValue("vessel", out var vessel)
            && vessel is IDictionary<string, object?> entry
            && entry.TryGetValue("identity", out var identity)
            && identity is IDictionary<string, object?> fields
            && fields.TryGetValue("id", out var id)
                ? id as string ?? ""
                : "";

        /* A clock that went backwards is a load, after which nothing held is known to be recent. */
        private void LetGoOfCraftNotRead(double ut)
        {
            if (ut >= _sweptUt && ut - _sweptUt < SweepIntervalUt)
            {
                return;
            }

            _sweptUt = ut;
            List<string>? gone = null;
            foreach (var craft in _heldByCraft)
            {
                if (craft.Value.ReadUt > ut || ut - craft.Value.ReadUt > ForgetAfterUt)
                {
                    (gone ??= new List<string>()).Add(craft.Key);
                }
            }

            if (gone != null)
            {
                foreach (var craft in gone)
                {
                    _heldByCraft.Remove(craft);
                }
            }
        }

        /*
         * A craft in physics range warms or cools on every reading, so each one is a
         * new tree, and a lane keeps dozens. Everything exactly equal to the tree
         * before is that tree's own object, which leaves a kept reading the size of
         * what moved. Only the containers of the new tree are written to: the one
         * before may already be on its way to a screen.
         */
        private static object? Shared(object? before, object? next)
        {
            if (before is IDictionary<string, object?> a && next is IDictionary<string, object?> b)
            {
                var equal = a.Count == b.Count;
                foreach (var pair in a)
                {
                    if (!b.TryGetValue(pair.Key, out var value))
                    {
                        equal = false;
                        continue;
                    }

                    var shared = Shared(pair.Value, value);
                    equal &= ReferenceEquals(shared, pair.Value);
                    b[pair.Key] = shared;
                }

                return equal ? before : next;
            }

            if (before is IList<object?> list && next is IList<object?> others)
            {
                var equal = list.Count == others.Count;
                for (var i = 0; i < Math.Min(list.Count, others.Count); i++)
                {
                    others[i] = Shared(list[i], others[i]);
                    equal &= ReferenceEquals(others[i], list[i]);
                }

                return equal ? before : next;
            }

            if (before is IList<double> numbers && next is IList<double> otherNumbers)
            {
                if (numbers.Count != otherNumbers.Count)
                {
                    return next;
                }

                for (var i = 0; i < numbers.Count; i++)
                {
                    if (!numbers[i].Equals(otherNumbers[i]))
                    {
                        return next;
                    }
                }

                return before;
            }

            return Equals(before, next) ? before : next;
        }

        private static bool Same(object? held, object? next, string? key, IDictionary<string, object?>? row)
        {
            if (held is IDictionary<string, object?> a)
            {
                if (next is not IDictionary<string, object?> b || a.Count != b.Count)
                {
                    return false;
                }

                foreach (var pair in a)
                {
                    if (!b.TryGetValue(pair.Key, out var other) || !Same(pair.Value, other, pair.Key, b))
                    {
                        return false;
                    }
                }

                return true;
            }

            if (held is IList<object?> list)
            {
                if (next is not IList<object?> others || list.Count != others.Count)
                {
                    return false;
                }

                for (var i = 0; i < list.Count; i++)
                {
                    if (!Same(list[i], others[i], key, row))
                    {
                        return false;
                    }
                }

                return true;
            }

            if (held is IList<double> numbers)
            {
                if (next is not IList<double> others || numbers.Count != others.Count)
                {
                    return false;
                }

                for (var i = 0; i < numbers.Count; i++)
                {
                    if (!(Math.Abs(others[i] - numbers[i]) < CoordinateResolution))
                    {
                        return false;
                    }
                }

                return true;
            }

            if (held is double from && next is double to)
            {
                switch (key)
                {
                    case "x":
                    case "y":
                    case "z":
                        return Math.Abs(to - from) < CoordinateResolution;
                    case "currentTemp":
                    case "skinTemp":
                        return Math.Abs(to - from) < TemperatureResolutionKelvin;
                    case "amount":
                        var max = row != null && row.TryGetValue("maxAmount", out var raw) && raw is double m ? m : 0;
                        if (from != to && (to == 0 || to == max))
                        {
                            return false;
                        }

                        return Math.Abs(to - from) < Math.Max(AmountResolution, AmountShareOfTank * max);
                    case "flow":
                    case "nominalFlow":
                        if ((from == 0) != (to == 0))
                        {
                            return false;
                        }

                        return Math.Abs(to - from) <= Math.Max(FlowResolution, FlowShare * Math.Abs(from))
                            && Math.Sign(from) == Math.Sign(to);
                }
            }

            return Equals(held, next);
        }
    }
}
