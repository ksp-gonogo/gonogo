using System;
using System.Collections.Generic;

namespace Gonogo.KSP
{
    /// <summary>
    /// The flight model last read off the craft, and its wire form. The craft is
    /// read only when its fingerprint changes, and every sample is answered with
    /// what is held: a channel's keyframe goes out only when a value is offered
    /// to it, so a craft that holds still is offered again and again.
    /// </summary>
    internal sealed class HeldFlightModel
    {
        /// <summary>One sample's answer: the figures held at <see cref="Ut"/>, null for no craft.</summary>
        public sealed class Sample
        {
            public double Ut;
            public Dictionary<string, object?>? Raw;
        }

        private ulong? _key;
        private Dictionary<string, object?>? _raw;

        private Dictionary<string, object?>? _wireOf;
        private object? _wire;

        /// <summary>Drops the fingerprint, so the next sample reads the craft whatever it holds.</summary>
        public void Forget() => _key = null;

        /// <summary>Main thread: calls <paramref name="read"/> only when <paramref name="key"/> differs from the last one read.</summary>
        public Sample Take(ulong key, Func<Dictionary<string, object?>?> read, double ut)
        {
            if (key != _key)
            {
                _raw = read();
                _key = key;
            }
            return new Sample { Ut = ut, Raw = _raw };
        }

        /*
         * The wire form is built once per read and the same instance handed back,
         * which the channel's change gate settles by reference rather than by
         * walking every part.
         */
        /// <summary>Publishing thread: the wire form of <paramref name="sample"/>, built by <paramref name="build"/>.</summary>
        public object? Wire(Sample sample, Func<Dictionary<string, object?>?, object?> build)
        {
            if (sample.Raw == null)
            {
                return null;
            }
            if (!ReferenceEquals(sample.Raw, _wireOf))
            {
                _wire = build(sample.Raw);
                _wireOf = sample.Raw;
            }
            return _wire;
        }
    }
}
