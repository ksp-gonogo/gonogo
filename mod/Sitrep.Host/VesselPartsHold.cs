using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// The <c>vessel.parts</c> channel source: the payload last given stands
    /// until some part reading moves from it by more than that reading's
    /// resolution, so a craft doing nothing new sends no new part tree. Part
    /// temperatures resolve to 1 K, resource amounts to 0.01 units or a ten
    /// thousandth of the tank, and flows to one percent. A tank reaching empty or
    /// full, a flow starting or stopping, and any other difference are sent at once.
    /// </summary>
    public sealed class VesselPartsHold
    {
        private const double TemperatureResolutionKelvin = 1.0;
        private const double AmountResolution = 0.01;
        private const double AmountShareOfTank = 1e-4;
        private const double FlowShare = 0.01;
        private const double FlowResolution = 1e-4;

        private object? _held;

        public object? BuildWire(KspSnapshot? snapshot)
        {
            var next = VesselPartsViewProvider.BuildPartsWire(snapshot);
            /* Measured from what was last given, so a slow drift adds up until it is sent. */
            if (next != null && _held != null && Same(_held, next, null, null))
            {
                return _held;
            }

            _held = next;
            return next;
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

            if (held is double from && next is double to)
            {
                switch (key)
                {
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
