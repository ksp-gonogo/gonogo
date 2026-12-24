using System;
using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Host.Comms;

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
    ///
    /// <para>A craft on rails is held by the game only as it was saved, and a save has no
    /// flow for any part. Such a reading keeps what the save has no value for as it was
    /// last read while the craft was loaded, for each part still there: the flows, the
    /// state of a module the save cannot tell, how the part's meshes stand, and a
    /// temperature the save leaves out. A craft not loaded since the game was has none.
    /// An engine that was burning draws no propellant, since nothing burns on rails.</para>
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

        /// <summary>The key of a <c>vessel</c> entry whose part rows were read from the craft's saved snapshot, true when they were.</summary>
        public const string FromSaveKey = "topologyFromSave";

        /// <summary>Gives <paramref name="host"/> the <c>vessel.parts</c> source, and lets it say when a load or a craft leaving the game drops what is held.</summary>
        public static void AddTo(IUplinkHost host)
        {
            var hold = new VesselPartsHold();
            host.AddChannelSource(VesselPartsViewProvider.PartsTopic, hold.BuildWire);
            (host as ICraftLaneHost)?.OnReadingsDropped(hold.DropReadAfter);
            (host as ICraftStateHost)?.OnCraftReleased(hold.Forget);
        }

        /// <summary>Drops every loaded reading later than <paramref name="ut"/>, all of them for negative infinity.</summary>
        public void DropReadAfter(double ut)
        {
            foreach (var craft in new List<string>(_loadedByCraft.Keys))
            {
                var readings = _loadedByCraft[craft];
                readings.RemoveAll(reading => reading.Ut > ut);
                if (readings.Count == 0)
                {
                    _loadedByCraft.Remove(craft);
                }
            }
        }

        /// <summary>Drops what is held for the craft <paramref name="vesselId"/>, which has left the game.</summary>
        public void Forget(string vesselId)
        {
            _heldByCraft.Remove(vesselId);
            _loadedByCraft.Remove(vesselId);
        }

        /* A far switch can put the clock back a few seconds past the newest reading, so older ones stand behind it. */
        private const int LoadedReadingsKept = 3;
        private const double LoadedReadingsApartUt = 30.0;

        private readonly Dictionary<string, List<LoadedReading>> _loadedByCraft = new Dictionary<string, List<LoadedReading>>(StringComparer.Ordinal);

        private readonly struct LoadedReading
        {
            public LoadedReading(object wire, double ut)
            {
                Wire = wire;
                Ut = ut;
            }

            public object Wire { get; }
            public double Ut { get; }
        }

        /* The newest reading is replaced until it stands well after the one before it, which is then kept as it is. */
        private void NoteLoaded(string craft, object wire, double ut)
        {
            if (!_loadedByCraft.TryGetValue(craft, out var readings))
            {
                readings = new List<LoadedReading>();
                _loadedByCraft[craft] = readings;
            }
            var last = readings.Count - 1;
            if (last >= 1 && readings[last].Ut - readings[last - 1].Ut < LoadedReadingsApartUt)
            {
                readings[last] = new LoadedReading(wire, ut);
                return;
            }
            readings.Add(new LoadedReading(wire, ut));
            if (readings.Count > LoadedReadingsKept)
            {
                readings.RemoveAt(0);
            }
        }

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
            var vessel = VesselOf(snapshot);
            var craft = CraftOf(vessel);
            /* No parts in this reading is a turn that did not read them, so what is held still stands. */
            if (next == null)
            {
                return null;
            }

            var fromSave = vessel != null && vessel.TryGetValue(FromSaveKey, out var saved) && saved is true;
            if (fromSave && _loadedByCraft.TryGetValue(craft, out var loaded))
            {
                KeepWhatTheSaveLacks(loaded[loaded.Count - 1].Wire, next);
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

            if (!fromSave && held.Wire != null)
            {
                NoteLoaded(craft, held.Wire, snapshot.Ut);
            }

            return held.Wire;
        }

        private static readonly string[] FlowKeys = { "flow", "nominalFlow", "unratedProcess" };
        private static readonly string[] TemperatureKeys = { "currentTemp", "skinTemp" };

        /* The loaded tree may be on its way to a screen, and the new one is written to later, so what is taken is copied. */
        private static void KeepWhatTheSaveLacks(object loadedWire, object savedWire)
        {
            var loadedById = new Dictionary<string, IDictionary<string, object?>>(StringComparer.Ordinal);
            foreach (var part in PartsOf(loadedWire))
            {
                if (part["id"] is string id && id.Length > 0)
                {
                    loadedById[id] = part;
                }
            }

            foreach (var part in PartsOf(savedWire))
            {
                if (part["id"] is string id && loadedById.TryGetValue(id, out var loaded))
                {
                    KeepFlows(loaded, part);
                    KeepPoses(loaded, part);
                    KeepModuleStates(loaded, part);
                    foreach (var key in TemperatureKeys)
                    {
                        part[key] ??= loaded[key];
                    }
                }
            }
        }

        private static IEnumerable<IDictionary<string, object?>> PartsOf(object wire) =>
            Rows(((IDictionary<string, object?>)wire)["parts"]);

        private static IEnumerable<IDictionary<string, object?>> Rows(object? list)
        {
            foreach (var item in (IList<object?>)list!)
            {
                yield return (IDictionary<string, object?>)item!;
            }
        }

        private static void KeepFlows(IDictionary<string, object?> loaded, IDictionary<string, object?> saved)
        {
            var burning = Burning(loaded);
            var rows = (IDictionary<string, object?>)saved["resources"]!;
            foreach (var resource in (IDictionary<string, object?>)loaded["resources"]!)
            {
                var from = (IDictionary<string, object?>)resource.Value!;
                /* A burning engine's charge row sums its alternator with whatever else the part draws. */
                if (!GivesAFlow(from) || (burning && resource.Key == "ElectricCharge"))
                {
                    continue;
                }
                if (!rows.TryGetValue(resource.Key, out var raw))
                {
                    /* A part that only draws or makes a resource has no tank of it to be saved. */
                    if (from["maxAmount"] is not double max || max == 0)
                    {
                        raw = new Dictionary<string, object?>(from);
                        rows[resource.Key] = raw;
                        StopIf(burning, (IDictionary<string, object?>)raw);
                    }
                    continue;
                }
                var to = (IDictionary<string, object?>)raw!;
                if (GivesAFlow(to))
                {
                    continue;
                }
                foreach (var key in FlowKeys)
                {
                    to[key] = from[key];
                }
                StopIf(burning, to);
            }
        }

        private static void StopIf(bool burning, IDictionary<string, object?> row)
        {
            if (burning && row["flow"] is double)
            {
                row["flow"] = 0.0;
            }
        }

        /* A module the save has in another state has moved the meshes since, and the save does not say to where. */
        private static void KeepPoses(IDictionary<string, object?> loaded, IDictionary<string, object?> saved)
        {
            if (loaded["shapePoses"] is not IList<object?> poses)
            {
                return;
            }
            var wasIn = new HashSet<(object?, object?)>();
            foreach (var state in Rows(loaded["moduleStates"]))
            {
                wasIn.Add((state["type"], state["state"]));
            }
            foreach (var state in Rows(saved["moduleStates"]))
            {
                if (!wasIn.Contains((state["type"], state["state"])))
                {
                    return;
                }
            }
            saved["shapePoses"] = new List<object?>(poses);
        }

        private static bool GivesAFlow(IDictionary<string, object?> row)
        {
            foreach (var key in FlowKeys)
            {
                if (row[key] != null)
                {
                    return true;
                }
            }
            return false;
        }

        /* Only an engine is given a measured draw of anything but electric charge. */
        private static bool Burning(IDictionary<string, object?> part)
        {
            var engine = false;
            foreach (var state in Rows(part["moduleStates"]))
            {
                engine |= Equals(state["type"], "engine");
            }
            if (!engine)
            {
                return false;
            }
            foreach (var resource in (IDictionary<string, object?>)part["resources"]!)
            {
                if (resource.Key != "ElectricCharge" && ((IDictionary<string, object?>)resource.Value!)["flow"] is double flow && flow < 0)
                {
                    return true;
                }
            }
            return false;
        }

        private static void KeepModuleStates(IDictionary<string, object?> loaded, IDictionary<string, object?> saved)
        {
            var states = (IList<object?>)saved["moduleStates"]!;
            var told = new HashSet<object?>();
            foreach (var state in Rows(states))
            {
                told.Add(state["type"]);
            }
            foreach (var state in Rows(loaded["moduleStates"]))
            {
                if (!told.Contains(state["type"]))
                {
                    states.Add(new Dictionary<string, object?>(state));
                }
            }
        }

        private static IDictionary<string, object?>? VesselOf(KspSnapshot snapshot) =>
            snapshot.Values.TryGetValue("vessel", out var vessel) ? vessel as IDictionary<string, object?> : null;

        private static string CraftOf(IDictionary<string, object?>? vessel) =>
            vessel != null
            && vessel.TryGetValue("identity", out var identity)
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
