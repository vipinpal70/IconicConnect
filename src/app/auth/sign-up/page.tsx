"use client";

import { useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
	COUNTRY_CODES,
	formatPhoneForStorage,
	validateNationalPhone,
} from "@/src/lib/phone";
import { Eye, EyeOff } from "lucide-react";
import Logo from "@/public/IconicConnectLogo.png";
import { CASE_HIERARCHY } from "@/src/lib/case-hierarchy";
import type { ServiceType } from "@/src/lib/case-status-mapping";

const SERVICE_TYPE_OPTIONS: { value: ServiceType; label: string; description: string }[] = [
	{ value: "design_only", label: "Design", description: "We deliver design files digitally" },
	{ value: "design_milling", label: "Design + Milling", description: "We design, then mill and ship the physical product" },
	{ value: "milling_only", label: "Milling", description: "Upload your finished design file — we mill and ship it, no design work" },
];

const PRODUCTS = Object.keys(CASE_HIERARCHY);

type FormData = {
	name: string;
	title: string;
	email: string;
	phone: string;
	labName: string;
	address: string;
	postalCode: string;
	city: string;
	state: string;
	country: string;
	password: string;
	confirmPassword: string;
};

const initial: FormData = {
	name: "",
	title: "",
	email: "",
	phone: "",
	labName: "",
	address: "",
	postalCode: "",
	city: "",
	state: "",
	country: "",
	password: "",
	confirmPassword: "",
};

export default function SignUpPage() {
	const router = useRouter();

	const [form, setForm] = useState<FormData>(initial);
	const [countryCode, setCountryCode] = useState("+91");
	const [enabledServiceTypes, setEnabledServiceTypes] = useState<ServiceType[]>([]);
	const [products, setProducts] = useState<string[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);

	const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		const { name, value } = e.target;
		setForm((prev) => ({
			...prev,
			[name]: name === "phone" ? value.replace(/\D/g, "") : value,
		}));
	};

	const toggleServiceType = (value: ServiceType) => {
		setEnabledServiceTypes((prev) =>
			prev.includes(value) ? prev.filter((t) => t !== value) : [...prev, value],
		);
	};

	const handleSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		setError(null);

		if (form.password !== form.confirmPassword) {
			setError("Passwords do not match.");
			return;
		}
		if (form.password.length < 10) {
			setError("Password must be at least 10 characters.");
			return;
		}
		const phoneError = validateNationalPhone(countryCode, form.phone);
		if (phoneError) {
			setError(phoneError);
			return;
		}
		if (enabledServiceTypes.length === 0) {
			setError("Please select at least one service you need.");
			return;
		}
		if (products.length === 0) {
			setError("Please select at least one product you need.");
			return;
		}

		setLoading(true);
		const fullPhone = formatPhoneForStorage(countryCode, form.phone);

		try {
			const profileRes = await fetch("/api/sign-up", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					email: form.email,
					password: form.password,
					fullName: form.name,
					title: form.title,
					phone: fullPhone,
					labName: form.labName,
					address: form.address,
					postalCode: form.postalCode,
					city: form.city,
					state: form.state,
					country: form.country,
					enabledServiceTypes,
					productCategories: products,
				}),
			});

			if (!profileRes.ok) {
				const errorData = await profileRes.json();
				const message = errorData.error || "Failed to create profile";
				setError(message);
				if (profileRes.status === 409) {
					toast.warning(message);
				} else {
					toast.error(message);
				}
				setLoading(false);
				return;
			}
		} catch (submitError) {
			console.error("[sign-up] request failed", submitError);
			setError("Unable to create your account. Please try again.");
			setLoading(false);
			return;
		}

		setLoading(false);
		router.replace("/auth/sign-in?registered=1");
		return;
	};

	return (
		<div className="min-h-screen bg-gray-50 flex items-center justify-center px-4 py-10">
			<div className="w-full max-w-2xl bg-white rounded-2xl border border-gray-100 p-8">
				{/* Brand */}
				<div className="flex justify-between items-start mb-6">
					{/* <div className="">
						<h1 className="text-xl font-semibold text-gray-900">
							Iconic<span className="text-teal-600"> Connect</span>
						</h1>
					</div> */}

					<Image
						src={Logo}
						alt="Iconic Connect Logo"
						width={100}
						height={100}
					/>

					<div className="">
						<h2 className="text-lg font-semibold text-gray-900">
							Please register here!
						</h2>
						<p className="text-sm text-gray-400">
							Join the network — fill in your details below
						</p>
					</div>
				</div>

				<form onSubmit={handleSubmit} className="space-y-6">
					{/* Personal Info */}
					<div>
						<p className="text-[11px] font-medium text-teal-600 tracking-widest uppercase mb-2">
							Personal info
						</p>
						<div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-black">
							<Field
								label="Full name"
								name="name"
								value={form.name}
								onChange={handleChange}
								required
							/>
							<Field
								label="Job Title"
								name="title"
								value={form.title}
								onChange={handleChange}
							/>
							<Field
								label="Email"
								name="email"
								type="email"
								value={form.email}
								onChange={handleChange}
								required
							/>
							<div>
								<label className="block text-xs font-medium text-gray-500 mb-1.5">
									Phone
								</label>
								<div className="flex gap-2">
									<select
										value={countryCode}
										onChange={(e) => setCountryCode(e.target.value)}
										className="px-3 border border-gray-200 rounded-lg text-sm text-gray-700 bg-gray-50 max-w-[100px]"
									>
										{COUNTRY_CODES.map((entry) => (
											<option
												key={`${entry.code}-${entry.label}`}
												value={entry.code}
											>
												{entry.code} {entry.label}
											</option>
										))}
									</select>
									<input
										type="tel"
										name="phone"
										value={form.phone}
										onChange={handleChange}
										inputMode="numeric"
										maxLength={countryCode === "+91" ? 10 : 15}
										placeholder={
											countryCode === "+91"
												? "10 digit mobile number"
												: "Phone number"
										}
										className="flex-1 px-3 py-2.5 text-gray-900 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-transparent transition"
									/>
								</div>
								<p className="mt-1 text-xs text-gray-400">
									{countryCode === "+91"
										? "Enter exactly 10 digits."
										: "Digits only."}
								</p>
							</div>
						</div>
					</div>

					<hr className="border-gray-100" />

					{/* Lab & Location */}
					<div>
						<p className="text-[11px] font-medium text-teal-600 tracking-widest uppercase mb-2">
							Lab &amp; location
						</p>
						<div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-black">
							<Field
								label="Lab name"
								name="labName"
								value={form.labName}
								onChange={handleChange}
							/>
							<div className="sm:col-span-2">
								<Field
									label="Street address"
									name="address"
									value={form.address}
									onChange={handleChange}
								/>
							</div>
							<Field
								label="Postal code"
								name="postalCode"
								value={form.postalCode}
								onChange={handleChange}
							/>
							<Field
								label="City"
								name="city"
								value={form.city}
								onChange={handleChange}
							/>
							<Field
								label="State"
								name="state"
								value={form.state}
								onChange={handleChange}
							/>
							<div className="sm:col-span-2">
								<Field
									label="Country"
									name="country"
									value={form.country}
									onChange={handleChange}
								/>
							</div>
						</div>
					</div>

					<hr className="border-gray-100" />

					{/* Services */}
					<div>
						<p className="text-[11px] font-medium text-teal-600 tracking-widest uppercase mb-2">
							Services you need
						</p>
						<div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
							{SERVICE_TYPE_OPTIONS.map((option) => (
								<label
									key={option.value}
									className={`flex items-start gap-2.5 p-3 border rounded-lg cursor-pointer transition ${
										enabledServiceTypes.includes(option.value)
											? "border-teal-500 bg-teal-50"
											: "border-gray-200 hover:border-gray-300"
									}`}
								>
									<input
										type="checkbox"
										checked={enabledServiceTypes.includes(option.value)}
										onChange={() => toggleServiceType(option.value)}
										className="mt-0.5 h-4 w-4 rounded border-gray-300 text-teal-600 focus:ring-teal-500"
									/>
									<div>
										<span className="block text-sm font-medium text-gray-900">
											{option.label}
										</span>
										<span className="block text-xs text-gray-500 mt-0.5">
											{option.description}
										</span>
									</div>
								</label>
							))}
						</div>
						<p className="mt-1.5 text-xs text-gray-400">
							Select at least one. Contact support if you need this changed later.
						</p>
					</div>

					<hr className="border-gray-100" />

					{/* Products */}
					<fieldset>
						<legend className="text-[11px] font-medium text-teal-600 tracking-widest uppercase mb-2">
							Products you need
						</legend>
						<label className="mb-2 flex w-fit items-center gap-2.5 text-sm text-gray-700 cursor-pointer">
							<input
								type="checkbox"
								checked={products.length === PRODUCTS.length}
								onChange={(e) => setProducts(e.target.checked ? PRODUCTS : [])}
								className="h-4 w-4 rounded border-gray-300 text-teal-600 focus:ring-teal-500"
							/>
							Select all
						</label>
						<div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
							{PRODUCTS.map((product) => (
								<label
									key={product}
									className={`flex items-center gap-2.5 p-3 border rounded-lg cursor-pointer transition ${
										products.includes(product)
											? "border-teal-500 bg-teal-50"
											: "border-gray-200 hover:border-gray-300"
									}`}
								>
									<input
										type="checkbox"
										checked={products.includes(product)}
										onChange={(e) =>
											setProducts((prev) =>
												e.target.checked ? [...prev, product] : prev.filter((p) => p !== product),
											)
										}
										className="h-4 w-4 rounded border-gray-300 text-teal-600 focus:ring-teal-500"
									/>
									<span className="text-sm font-medium text-gray-900">{product}</span>
								</label>
							))}
						</div>
						<p className="mt-1.5 text-xs text-gray-400">
							Select at least one. Standard prices apply; you can see them once your account is approved.
						</p>
					</fieldset>

					<hr className="border-gray-100" />

					{/* Security */}
					<div>
						<p className="text-[11px] font-medium text-teal-600 tracking-widest uppercase mb-3">
							Security
						</p>
						<div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-black">
							<div>
								<Field
									label="Password"
									name="password"
									type="password"
									value={form.password}
									onChange={handleChange}
									placeholder="••••••••"
									required
								/>
								<p className="text-xs text-gray-400 mt-1">Min. 10 characters</p>
							</div>
							<Field
								label="Confirm password"
								name="confirmPassword"
								type="password"
								value={form.confirmPassword}
								onChange={handleChange}
								placeholder="••••••••"
								required
							/>
						</div>
					</div>

					{error && (
						<p className="text-sm text-red-500 bg-red-50 px-4 py-2.5 rounded-lg">
							{error}
						</p>
					)}

					<div className="flex items-center justify-between pt-1">
						<button
							type="submit"
							disabled={loading}
							className="px-7 py-2.5 bg-teal-600 text-white text-sm font-medium rounded-lg hover:bg-teal-700 disabled:opacity-50 disabled:cursor-not-allowed transition"
						>
							{loading ? "Creating account..." : "Create account"}
						</button>
						<p className="text-sm text-gray-400">
							Already registered?{" "}
							<Link
								href="/auth/sign-in"
								className="text-teal-600 font-medium hover:underline"
							>
								Sign in
							</Link>
						</p>
					</div>
				</form>
			</div>
		</div>
	);
}

// Reusable field component
function Field({
	label,
	name,
	value,
	onChange,
	placeholder,
	type = "text",
	required = false,
}: {
	label: string;
	name: string;
	value: string;
	onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
	placeholder?: string;
	type?: string;
	required?: boolean;
}) {
	const [showPassword, setShowPassword] = useState(false);
	const isPasswordType = type === "password";
	const inputType = isPasswordType
		? showPassword
			? "text"
			: "password"
		: type;

	return (
		<div>
			<label className="block text-xs font-medium text-gray-500 mb-1.5">
				{label}
			</label>
			<div className="relative">
				<input
					type={inputType}
					name={name}
					value={value}
					onChange={onChange}
					placeholder={placeholder}
					required={required}
					className={`w-full px-3 py-2.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-transparent transition ${isPasswordType ? "pr-10" : ""}`}
				/>
				{isPasswordType && (
					<button
						type="button"
						onClick={() => setShowPassword(!showPassword)}
						className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-400 hover:text-gray-600 focus:outline-none"
					>
						{showPassword ? (
							<EyeOff className="h-4 w-4" aria-hidden="true" />
						) : (
							<Eye className="h-4 w-4" aria-hidden="true" />
						)}
					</button>
				)}
			</div>
		</div>
	);
}
